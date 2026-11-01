---
name: verify-leaseting-api
description: Drive the Leaseting NestJS HTTP API at /api/v1 (health, Better Auth sign-in, staff properties, operator onboarding) from a real local server. Use when proving API behavior, checking a backend change, or verifying auth, tenancy, or CRUD against the running app rather than unit tests.
---

# Verify Leaseting API

Leaseting is a property-management backend. The surface a staff user, resident app, or parking terminal actually hits is this HTTP API (`leaseting-api`), not a page in this repo. The Angular staff web app (port 4200), Residence Care, and the parking handheld are separate clients. This skill drives the API the way those clients do: JSON (and multipart) over `/api/v1`, with Better Auth bearer tokens.

`test/app.e2e-spec.ts` is a stub (`GET /` → Hello World) and does not replace this harness.

## Launch

Run every command from the repository root. Requirements: Bun, PostgreSQL, a filled `.env` (see `.env.example`). Do not run `prisma migrate reset` as part of verification — that destroys the local database.

```bash
bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs launch
```

That starts `bun run start` (`nest start`, no watcher) with `PORT=8000` and `APP_URL=http://localhost:8000`, writes `.cursor/skills/verify-leaseting-api/runtime/instance.json` (pid, port, log path), and waits until `GET /api/v1/health` returns HTTP 200 with database `up`. Ready log line in `runtime/server.log`: `Nest application successfully started`. First compile can take over a minute.

Do not use `bun run start:dev` for verification. `nest-cli.json` sets `deleteOutDir: true`, so the watcher often recompiles immediately after the first emit and races the health probe. Daily development still uses `start:dev`; this harness needs a single pid that keeps listening.

If 8000 already answers HTTP and this run did not start it, launch refuses. Do not drive that foreign process. A second API can share the same Postgres if you pass a free port explicitly:

```bash
bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs launch --port 18000
```

Set `VERIFY_BASE_URL=http://127.0.0.1:18000` for later commands. Both processes share `DATABASE_URL` (`lease_linq` on localhost:5432). Mutations are visible to the user's own server.

Teardown is `cleanup` (below). It kills the pid in `instance.json` and the Windows process tree (`taskkill /T`). It never kills by process name.

Seeded accounts (from `prisma/seeds/accounts.ts`, not the outdated README table):

| Audience | Email | Password |
| --- | --- | --- |
| `staff` | `admin@leaseting.com` | `SEED_PASSWORD` or `admin123` |
| `admin` (platform super admin) | `admin@icarusautomation.com` | `SEED_PASSWORD` or `admin123` |
| `parking` | `parkingattendant@leaseting.com` | `SEED_PARKING_PASSWORD` or `parking123` |

`staff` is an owner of organization slug `icarus-automation`. Public email sign-up is disabled.

## Doctor

Run this first whenever anything looks off, and after every launch.

```bash
bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs doctor
```

Worth driving only when all of these hold:

- `GET {baseUrl}/api/v1/health` is HTTP 200
- Body unwraps to `status: "ok"` and `details.database.status` (or `info.database.status`) is `"up"`
- `runtime/instance.json` exists, its `baseUrl` matches, and its `pid` is still alive

Exit `2` means the API is down or the database probe failed. Exit `3` means a healthy foreign instance owns the port — stop; do not send authenticated requests at it.

## Drive

Harness: `scripts/verify.mjs`. Prefer its `request` / `sign-in` commands over ad-hoc curl so cookies/tokens, redaction, and evidence files stay consistent.

```bash
bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs sign-in --as staff --out .cursor/skills/verify-leaseting-api/evidence/<feature>/sign-in.json
bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET /api/v1/users/me --as staff --out .cursor/skills/verify-leaseting-api/evidence/<feature>/me.json
bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request POST /api/v1/auth/sign-in/email --json email=... --json password=... --expect-status 401 --out ...
bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request POST /api/v1/properties --as staff --form name=verify-... --form propertyTypeId=<uuid> --form addressLine=... --form city=... --out .cursor/skills/verify-leaseting-api/evidence/<feature>/create.json
```

Rules:

- Global prefix is `api`, URI version `1`. Every business path is `/api/v1/...`.
- Nest JSON routes are wrapped `{ statusCode, message: "Success", data }`. Paginated lists nest again: `data.data` and `data.meta`.
- Better Auth routes under `/api/v1/auth/*` are unwrapped. Sign-in is `POST /api/v1/auth/sign-in/email` with `{ email, password }`. Session proof is `GET /api/v1/auth/get-session`. Sign-out is `POST /api/v1/auth/sign-out`. Native clients authenticate with `Authorization: Bearer` from the `set-auth-token` response header (the harness stores that token).
- Errors are `{ statusCode, message, error, path, timestamp }` — no Success envelope.
- Staff property writes use `multipart/form-data` (`--form`). JSON create will not populate `CreatePropertyDTO` because `FileInterceptor` only parses multipart.
- Staff data is RLS-scoped to `session.activeOrganizationId`. A missing active org returns 403 `No active organization selected for this request`. The seeded owner has one membership, so sign-in pins the org. Super admin has no membership; use `/api/v1/internal/organizations`, not tenant tables.
- Parking and Residence Care sessions are audience-locked. `GET /api/v1/properties --as parking` returns 403 `Insufficient permissions`. `GET /api/v1/users/me --as parking` is 200 with `audience` `parking` so the staff client can reject the session.
- Rate limit is 100 requests / 60s per IP (`ThrottlerGuard`). Health skips it. Do not tight-loop sign-in.
- Read the feature map before proving a behavior. Driving one convenient entry point is incomplete when the map lists others.

## Evidence

Write proof under `.cursor/skills/verify-leaseting-api/evidence/<feature>/`. That directory is gitignored. Cleanup must not delete it.

Proof standards:

- Hit the real `/api/v1` routes a client uses. Do not call Prisma, seed scripts, or test-only endpoints to claim the feature works.
- Capture the request (method, path, status) and the resulting body, not only the final status code.
- For mutations, follow with a read (`GET` the created id, or list/filter) and, for properties, confirm the row is absent from `GET /api/v1/properties` after archive.
- Redact tokens, passwords, and `set-auth-token`. The harness already redacts those keys in `--out` files.
- Record the feature file id and which `--as` audience was used.
- Side effects live in Postgres. Optional confirmation: the created property id appears in a subsequent `GET /api/v1/properties/:id` and disappears from the list after `DELETE /api/v1/properties/:id` (archive).
- External systems: R2 uploads, Semaphore SMS, and OpenRouter OCR are production boundaries. Skip image upload / receipt-scan / remind when those keys are unset or you cannot observe the far side; still prove the JSON path that does not need them.

## Cleanup

```bash
bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs sign-out --as staff
bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs cleanup
```

`cleanup` stops only the process recorded in `runtime/instance.json`. It leaves `evidence/` in place. Archive rows created for the run (`verify-` prefix) with the matching `DELETE`/`archive` route before killing the server when the recipe created them. There is no API to delete an organization; do not create one unless the internal-organizations recipe requires it, and then leave it named `verify-*`.

## Helpers

All invocation is through one script:

```bash
bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs doctor
bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs launch [--port 8000]
bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs sign-in --as staff|admin|parking [--out file]
bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request METHOD PATH [--as staff|admin|parking] [--json k=v] [--body-file file.json] [--form k=v] [--expect-status N] [--out file]
bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs sign-out --as staff|admin|parking
bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs cleanup
```

`--help` prints the same list. Session tokens live in `runtime/session-<audience>.json` (gitignored). Server stdout/stderr is `runtime/server.log`.
