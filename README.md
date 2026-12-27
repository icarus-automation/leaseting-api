# NestJS PostgreSQL Backend Template

> Internal use — Geoplan Philippines

Small backend starter for admin dashboards and internal tools.

Stack: NestJS, PostgreSQL, Prisma, Better Auth, Bun.

## Quick Start

Requirements: Bun and PostgreSQL.

```bash
git clone -b nestjs-postgres-passport https://github.com/Geoplan-Philippines/backend-boilerplate <project-name>
cd <project-name>

bun install
cp .env.example .env
```

PowerShell:

```powershell
Copy-Item .env.example .env
```

Update `.env`:

```env
APP_URL=http://localhost:8000
PORT=8000
DATABASE_URL=postgresql://postgres:password@localhost:5432/my_database?schema=public
BETTER_AUTH_SECRET=replace-with-at-least-32-characters
CORS_ALLOWED_ORIGINS=http://localhost:4200
```

Run:

```bash
bunx prisma migrate dev
bunx prisma db seed
bun run start:dev
```

API:

```text
http://localhost:8000/api/v1
```

Health check:

```bash
curl http://localhost:8000/api/v1/health
```

## Deployment

Production runs on the VPS from `ghcr.io/icarus-automation/leaseting-api`, built
by `.github/workflows/build-image.yml` on every push to `main`. Stack and steps:
`docker-compose.yml` and `docs/deployment.md`.

## Default User

Public sign-up is disabled (`emailAndPassword.disableSignUp`) -- the frontend
only implements login. Accounts are created by `bunx prisma db seed` (bootstrap
super admin) or via the `/internal/organizations` endpoints below (Postman only).

| Field | Value |
| --- | --- |
| Email | `admin@geoplan.ph` |
| Password | `admin123` |
| Role | `admin` (platform super admin) |

Change the seed email/password in `prisma/seeds/index.ts` before using this in a real project.

## Included

- Auth: [Better Auth](https://www.better-auth.com/) email/password (public
  sign-up disabled), via [`@thallesp/nestjs-better-auth`](https://github.com/ThallesP/nestjs-better-auth)
  (global guard, `@AllowAnonymous()`/`@OptionalAuth()`, `@Session()` decorator,
  `@Roles()` for the admin-plugin system role)
- Multi-tenancy: Better Auth [organization plugin](https://www.better-auth.com/docs/plugins/organization)
  + Postgres RLS (`prisma/rls/tenant-policies.sql`, enforced in production by
  the non-superuser owner role `scripts/ensure-owner-role.ts` creates)
- Onboarding: `/internal/organizations` -- operator-only, Postman-triggered
  endpoints to provision a new organization + owner account, list organizations,
  and add users to an existing organization (super-admin only)
- Users: list and get user by ID
- Database: Prisma + PostgreSQL
- Config: Zod-validated environment variables
- Security: Helmet, CORS allowlist, rate limiting
- API basics: global validation, response wrapper, exception filter
- Health: database health check

## Main Endpoints

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/api/v1/auth/sign-in/email` | Public | Login |
| `GET` | `/api/v1/auth/get-session` | Session | Current session |
| `GET` | `/api/v1/users/me` | Session | Current user |
| `POST` | `/api/v1/users/me/password` | Session (staff) | Add a password to an account that has none, e.g. after joining with Google |
| `GET` | `/api/v1/users` | `members:view` | List users in the active organization |
| `GET` | `/api/v1/users/:id` | `members:view` | Get a user in the active organization |
| `GET` | `/api/v1/members` | `members:view` | List, search and filter members, with property access and last active |
| `PATCH`/`POST` | `/api/v1/members/:memberId/...` | `members:*` | Change role, deactivate, reactivate, transfer ownership |
| `GET`/`PUT` | `/api/v1/members/:memberId/property-access` | `members:view`, `members:update` | Read or set a staff member's property limits |
| `GET`/`PUT` | `/api/v1/parking-attendants/:id/property-access` | `parking_attendants:manage` | Read or set a parking attendant's property limits |
| `GET`/`POST` | `/api/v1/invitations...` | `members:*`, public accept | Invite (any active role, optional property limits), resend, revoke, list, preview, accept |
| `GET`/`POST`/`PATCH`/`DELETE` | `/api/v1/roles...` | `roles:view`, `roles:manage` | List, get, create, edit, duplicate, switch and delete custom roles |
| `GET` | `/api/v1/audit-events` | `audit_log:view` | Read the organization's audit log |
| `GET`/`POST`/`PUT` | `/api/v1/announcements...` | `announcements:*` | List, write, edit, publish and remove building notices, for every property, one property or chosen units |
| `GET` | `/api/v1/portal/announcements`, `/:id` | Resident | The active notices for the signed-in resident's homes |
| `POST` | `/api/v1/maintenance-requests/:id/comments` | `maintenance_requests:manage` | Reply to the tenant, or add an internal note (`isInternal: true`) |
| `POST` | `/api/v1/portal/maintenance-requests/:id/comments` | Resident | Reply on their own request. Internal notes are never returned on the portal |
| `POST` | `/api/v1/internal/organizations` | Super admin | Create organization + owner account |
| `GET` | `/api/v1/internal/organizations` | Super admin | List organizations |
| `POST` | `/api/v1/internal/organizations/:organizationId/users` | Super admin | Add a user to an organization |
| `GET` | `/api/v1/health` | Public | API/database health |

`/api/v1/auth/sign-up/email` is disabled -- accounts are provisioned via seeding,
the `/internal/organizations` endpoints above, or an accepted invitation.

Full Better Auth route list (organization plugin, sign-out, etc.) is mounted
under `/api/v1/auth/*` per `src/core/auth/auth.ts`.

## After Cloning

1. Rename the project in `package.json`.
2. Update `.env`.
3. Change the seed user in `prisma/seeds/index.ts`.
4. Add business modules under `src/modules`.
5. Add or change models in `prisma/schema/<domain>.prisma` (see `AGENTS.md`),
   then run `bunx prisma migrate dev`.
6. For a new tenant-owned table: add its block to `prisma/rls/tenant-policies.sql`
   and paste the same block into the migration that creates it.

## Useful Scripts

```bash
bun run start:dev
bun run build
bun run start:prod
bun run test
bun run test:e2e
bun run lint
```

`bun run test:db` runs the specs under `test/db` against a real Postgres. Set
`TEST_DATABASE_URL` to a migrated, throwaway database, ideally as `app_user`
(`bun run db:setup-app-role`) so RLS applies. The audit log is append-only, so
the rows these specs write stay.

### Kit eval

`bun run eval:kit` measures Ask Kit and Intelligent Search: about 40 common
questions (parking, billing, tenants, leases, work orders, help, drafting and
files), about 15 search queries and the dashboard flavor line. It boots the
built API (`bun run build` first) on port 8123 against a seeded database, reads
the expected answers from the app's own screens (Parking Overview, Tenants,
Leases, Audit log) and prints a pass rate and latency per suite.

```bash
KIT_EVAL_DATABASE_URL=postgresql://app_user:…@localhost:5432/<seeded db> \
KIT_EVAL_DOCS_URL=http://localhost:3123 \
bun run eval:kit -- --candidate deepseek:deepseek-v4-pro
```

- Seed the database with `db:seed` and `db:seed:prod`. Connect as `app_user`
  so RLS applies as in production. The first run records one plan switch at
  Vehicle Out (through the terminal endpoints) for the Audit log cases.
- `--candidate <spec>` or `--candidate <role>=<spec>` compares each Kit role
  against the baseline (the built-in `KIT_MODEL_*` defaults, or
  `--baseline`) on the cases that role decides.
- `--suites chat,documents,search,flavor`, `--only <case ids>`, `--port` and
  `--out <file.json>` narrow or redirect a run. Cases live in
  `test/evals/kit/kit-eval.cases.ts`.

## Add Only When Needed

Good additions for most real projects:

- Role guard if roles need different access.
- Request logging for production debugging.
- Swagger/OpenAPI if another developer or frontend team consumes the API.
- Docker Compose for one-command local PostgreSQL setup.
- Password reset if users manage their own accounts.
- Refresh tokens if the app needs stricter session control.

Skip by default:

- Social login
- Payments
- File uploads
- Queues/jobs
- Microservices
- Complex permission systems

