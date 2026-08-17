# Row Level Security (RLS) — local setup

Multi-tenant isolation is enforced at the Postgres level, keyed off an
`app.current_org_id` session variable. The app-side mechanism already exists:

- `src/core/database/tenant-context.ts` — `withTenantContext(prisma, organizationId)`
  sets `app.current_org_id` and runs the query in the same DB transaction.
- `src/core/database/tenant-prisma.service.ts` — `TenantPrismaService`, a
  request-scoped provider that builds that client from the current session's
  `activeOrganizationId`. Inject this (not `PrismaService`) in any service
  that touches tenant-owned data.

RLS is now enabled on the database. All 18 tenant-owned tables have `ENABLE ROW
LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and a `tenant_isolation` policy.
`prisma/migrations/20260816231500_apply_rls_policies/` re-applies
`prisma/rls/tenant-policies.sql` in full, so that migration — not the older
per-table ones — is the one that matches the source-of-truth file.
Do not enable RLS on Better Auth's own tables (`users`, `sessions`,
`organizations`, `members`, etc.) — its queries don't go through
`TenantPrismaService` and don't set `app.current_org_id`, so RLS there would
just break login/org management.

## Production enforces this; local does not

Deployed, the app connects as `leaseting` — a `NOSUPERUSER NOBYPASSRLS` role
that *owns* the database, created on every boot by `scripts/ensure-owner-role.ts`
(see `docs/setup/deployment.md`). Owning the schema is what lets that same
single connection string run `prisma migrate deploy`; `FORCE ROW LEVEL SECURITY`
is what keeps the policies applying to it anyway.

So the policies bite in production and are inert locally. A query against a
tenant-owned table through plain `PrismaService` returns rows on your machine
and zero rows on the server. That asymmetry is the one thing to keep in mind
while writing services — go through `TenantPrismaService`, `withTenantContext`
or `runInTenantTransaction`, and verify locally with `SET ROLE` (below).

## Why a superuser connection isn't enough

Postgres RLS is always bypassed by superusers, and by a table's owner unless
that table has `FORCE ROW LEVEL SECURITY` set. Local dev typically connects
as the `postgres` superuser, which silently ignores every policy no matter
what. To actually exercise RLS locally you need a second, restricted,
non-superuser role that the app connects as, while migrations/seed still run
as the superuser/owner.

**This project currently has one `DATABASE_URL` used for everything**
(migrations, seed, and the app). Until it's split into two roles (see below),
RLS is applied on the database but not actually enforced for local app
requests — you're running as the bypassing superuser. RLS is still worth
having enabled now: it protects any non-superuser connection (staging/prod),
and lets you verify policies manually (see below).

## Resetting your local DB (do this every time)

`prisma migrate reset` drops the whole database and recreates it. The
`app_user` role itself survives (roles are cluster-level, not per-database),
but its `GRANT`s and default privileges are per-database — reset wipes them.
So every reset needs both steps:

```bash
bun x prisma migrate reset   # drops db, reapplies migrations, auto-seeds
bun run db:setup-app-role    # re-grants app_user access (required every time)
bun run start:dev
```

Skipping step 2 doesn't break anything visibly at first — the app still runs
as the owner (`DATABASE_URL`), which bypasses RLS anyway. It only matters
once you're testing through `app_user` (see "Verifying it locally" below),
where you'd otherwise hit permission-denied errors on tables that look like
they should already have grants.

## app_user role setup

`scripts/setup-app-role.ts` automates the role creation + grants below. It's
idempotent (safe to re-run after every `migrate reset`, whenever new tables
are added, or to rotate the password) and env-driven, so the same script
works for local and prod:

```bash
bun run db:setup-app-role
```

It reads two env vars:

- `DATABASE_URL` — must be the **owner/superuser** connection (same one
  `prisma migrate` uses). The script refuses to run if it's already connected
  as `app_user`.
- `APP_USER_DB_PASSWORD` — the password to create/sync for `app_user`. Set a
  throwaway value locally; use a real secret in prod's env config.

For prod, run it once per environment (e.g. manually, or as a deploy step)
pointed at that environment's owner `DATABASE_URL` and a strong
`APP_USER_DB_PASSWORD` — there's nothing local-only about it.

Equivalent raw SQL, if you ever need to run it by hand (`psql` or a DB GUI):

```sql
-- 1. App role. Login-capable, NOT superuser, NOT the table owner.
CREATE ROLE app_user WITH LOGIN PASSWORD 'app_user_local_pw';

-- 2. Grant schema usage + table privileges (re-run whenever new tables are added).
GRANT USAGE ON SCHEMA public TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user;
```

Switching the running app over to `app_user` requires splitting
`DATABASE_URL` (owner, for `prisma migrate`/seed/DDL) from a second
connection string (app_user, for the running app) — `prisma.config.ts` and
`src/core/database/prisma.client.ts` both currently read the single
`DATABASE_URL`. Until that split is done, use `SET ROLE app_user` in `psql`
to verify policies (below) rather than pointing the whole app at it, since
`prisma/seed.ts` writes through the plain (non-tenant-scoped) client and
would get blocked by the `WITH CHECK` policy with no `app.current_org_id`
set.

## Policy definition

Source of truth: `prisma/rls/tenant-policies.sql`. Applied to the database
via its own dedicated migration, not appended to a Prisma-generated one —
Prisma has no `@rls` concept, so this SQL is invisible to its schema diffing
either way.

```sql
ALTER TABLE properties ENABLE ROW LEVEL SECURITY;
ALTER TABLE properties FORCE ROW LEVEL SECURITY; -- also applies to the table owner

DROP POLICY IF EXISTS tenant_isolation ON properties;
CREATE POLICY tenant_isolation ON properties
  USING (organization_id = current_setting('app.current_org_id', true))
  WITH CHECK (organization_id = current_setting('app.current_org_id', true));
```

`organization_id` is a Prisma `String` (`TEXT` column, not native `uuid`) —
don't cast `current_setting(...)` to `::uuid`, it'll fail with
`operator does not exist: text = uuid`.

`current_setting(..., true)` returns `NULL` instead of erroring when unset —
with the policy above, `NULL` matches nothing, so a query made through plain
`PrismaService` (no org context set) simply sees zero rows instead of
leaking cross-tenant data.

When a new tenant-owned table is added:

1. Add the model + `organizationId` column in `schema.prisma`.
2. `bun x prisma migrate dev --create-only --name add_x_table`
3. Add its RLS block to `prisma/rls/tenant-policies.sql`.
4. Paste that block into the new (empty) migration.sql.
5. `bun x prisma migrate dev` to apply.

## Verifying it locally

```sql
SET ROLE app_user;
SELECT set_config('app.current_org_id', '<some-org-id>', true);
SELECT * FROM properties; -- only that org's rows

SELECT set_config('app.current_org_id', '<a-different-org-id>', true);
SELECT * FROM properties; -- different rows, or empty
RESET ROLE;
```

## App-side usage

```ts
@Injectable()
export class PropertiesService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  findAll() {
    return this.tenantPrisma.client.property.findMany();
  }
}
```

`TenantPrismaService` throws `ForbiddenException` if the request has no
`activeOrganizationId` in session, so a missing org context fails loudly
in the app layer too — RLS is the last line of defense, not the only one.

## Fresh clone setup (first time only)

After this, use "Resetting your local DB" above for every subsequent reset.

1. `cp .env.example .env`, then fill in:
   - `DATABASE_URL` — your local Postgres connection string.
   - `BETTER_AUTH_SECRET` — any string 32+ chars.
   - `APP_USER_DB_PASSWORD` — any local value; used by `db:setup-app-role`.
   - `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`,
     `R2_PUBLIC_BASE_URL` — all required, app fails to boot without them
     (`env.config.ts` has no defaults for these). Get a Cloudflare R2 bucket
     + API token even for local dev, or file uploads (unit/floor images)
     won't work.
2. `bun install`
3. `bun x prisma migrate dev` — applies migrations, auto-seeds.
4. `bun run db:setup-app-role` — creates the `app_user` role + grants.
5. `bun run start:dev`

Seeding: `prisma.config.ts` runs `bun prisma/seed.ts` automatically after
`migrate dev`/`migrate reset` when there are pending migrations. To reseed
manually: `bun run db:seed`. It creates the super admin
(`admin@icarusautomation.com` / `admin123`) and the Icarus.Automation org with
its owner (`acegabriel0809@gmail.com` / `pogingace`); both passwords come from
`SEED_PASSWORD` when that is set, which is how production seeds itself.

Portfolio fixtures are separate: `bun run db:seed:demo` for the full local
demo (two properties, 15 months of history), `bun run db:seed:prod` for what a
production database opens with (Brickstone, five tenancies, two months). Both
share `prisma/seed-support.ts`.
