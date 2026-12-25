---
name: prisma-nest-postgres
description: >
  How to change the database and query it in leaseting-api (NestJS, Prisma 7,
  PostgreSQL with row level security). Use for any task that touches
  prisma/schema/*.prisma, prisma/migrations, tenant policies, PrismaService,
  TenantPrismaService, raw SQL, transactions, seeds or backfills. Covers creating
  and applying migrations on the local database, what needs the developer's go-ahead,
  and how to keep one organization's data out of another's.
---

# Prisma in leaseting-api

Agents create migrations and apply them to the **local** database. Prisma generates and names every migration. Staging and production migrate themselves on deploy.

## Changing the schema

1. **Check the target.** `bunx prisma migrate status` prints the database, the host and what is pending, without the password. Continue only if the host is `localhost` or `127.0.0.1`.
2. **Edit the model** in `prisma/schema/<domain>.prisma`. A new domain gets its own file; `schema.prisma` holds only the generator and datasource.
3. **Create the migration without applying it:**
   ```bash
   bunx prisma migrate dev --create-only --name add_due_day_to_leases
   ```
   This first applies migrations that were already pending, such as a teammate's. Mention them in your report.
4. **Read the generated SQL.** Check it against [Risky changes](#risky-changes), and add any [SQL Prisma can't write](#sql-prisma-cant-write).
5. **Apply it and update the client:**
   ```bash
   bun run db:migrate:deploy
   bunx prisma generate
   ```
6. **Verify.** `bunx prisma migrate status` says the schema is up to date, and `bun run test` passes. For new SQL or policies, also run `bun run test:db` against a throwaway database (see the README).
7. **Report** the migration's name, the database it was applied to, and any other migration that was applied with it.

If the local database can't be reached, stop after step 2 and give the developer the commands.

## Limits

| Never | Instead |
| --- | --- |
| `prisma migrate reset`, or accepting a reset | Stop and show the developer what Prisma reported |
| `prisma db push` | A migration. `db push` leaves no history to deploy |
| Migrating any host but localhost by hand | Let the deploy do it: `docker/entrypoint.sh` runs `migrate deploy` on every boot |
| Making up a migration folder or timestamp | `--create-only`. A made-up time can sort before or after a teammate's migration |
| Editing a migration after it was applied anywhere, or committed | A new migration |
| Seeding with the real `.env` | Ask first. `db:seed:prod` uploads files to the real R2 bucket |

Without a terminal, `migrate dev` stops with an error instead of asking a question:

- **"non-interactive"**: applying would lose data or needs an answer. Use `--create-only`, read the SQL, and follow the next section.
- **"Drift detected"**: the database was changed outside migrations. Show the listed differences to the developer. Don't reset, and don't edit the history table to hide them.

## Risky changes

Get the developer's go-ahead **before applying** any of these, even locally. Say what would be lost or could fail.

| Change | What happens | Do this |
| --- | --- | --- |
| Rename a column or table | Prisma writes a drop and an add, so the data is lost | Replace them with `ALTER TABLE ... RENAME` in the migration |
| Drop a column or model | Its data is deleted for good | Confirm that nothing reads it, including the deployed version |
| Make an optional field required | Fails if any row is null | Add a default, or fill the rows first |
| Change a column's type | Prisma may drop and recreate it | Write an `ALTER COLUMN ... TYPE ... USING` cast |
| Add a unique constraint | Fails if there are duplicates | Count the duplicates first |
| Add `onDelete: Cascade` | Deleting the parent also deletes these rows | Confirm it is intended |

For a rename or drop that the running version still uses, split it across two deploys: add the new column and start using it, then drop the old one later.

Keep large data moves out of migrations, because the container won't start until they finish. A short `UPDATE` that a constraint in the same migration needs is fine. Anything bigger goes in `scripts/backfill-<name>.ts`.

## SQL Prisma can't write

Policies, extensions, partial indexes and check constraints aren't in the Prisma schema. Create the file with `--create-only` (it is empty when the schema didn't change), then write the SQL in it. Add a short comment on why it is needed, and point it out in your report so the developer reviews it.

**Every new table that holds an organization's data needs row level security in the migration that creates it.** Add its block to `prisma/rls/tenant-policies.sql` and paste the same block into the migration:

```sql
ALTER TABLE "invoices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invoices" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "invoices";
CREATE POLICY "tenant_isolation" ON "invoices"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));
```

`tenant-policies.spec.ts` fails if a table is in `tenant-policies.sql` but in no migration. It can't catch a table missing from both.

## Querying

Pick the client by who owns the data. `src/core/database` has all of them, and `PrismaModule` is global.

| Need | Use |
| --- | --- |
| An organization's data in a request | `TenantPrismaService.client` |
| Several of those steps that must succeed together | `runInTenantTransaction(prisma, organizationId, (tx) => ...)`, with every query on `tx` |
| Jobs, or tables without an organization | `PrismaService`; for one organization, wrap it with `withTenantContext` |
| Scripts and seeds outside Nest | `prisma` from `prisma.client.ts` |

- **Creates set `organizationId` themselves.** The policy rejects a wrong value; it doesn't fill one in.
- **Raw SQL on `TenantPrismaService.client` is not scoped.** Only model calls are. Batch `set_config` with the query in one `$transaction`, as `close-names.ts` does.
- **`users` and `members` have no policy.** Filter by the membership's organization, or people from other organizations show up.
- **Local superusers skip policies.** Test isolation as `app_user` (`bun run db:setup-app-role`).
- **Use tagged templates for raw SQL** (`$queryRaw`, `Prisma.sql`). Never put input into `$queryRawUnsafe`.

## Conventions

- Import types and `Prisma` from `@prisma/client`.
- Map names to snake_case: `@map("due_day")`, `@@map("leases")`.
- Store money as `Decimal @db.Decimal(12, 2)` and calculate with `Prisma.Decimal`, never `number`.
- Archive with `isArchived` where the model has it, and filter on it. There is no `deletedAt`.
- Page lists with `PaginationQueryDTO` (`page`, `limit` up to 50) and a stable `orderBy`.
- Select only the fields a response needs, and type inputs with `Prisma.*Input` instead of repeating the model.
- Never commit `.env`. New variables go in `.env.example` and `src/core/config/env.config.ts`.
