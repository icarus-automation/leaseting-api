# Sign in

Sign in exchanges an email and password for a session the staff web app, Residence Care, or parking terminal can reuse, and sign-out ends that session.

## Sub-features

- `signin-staff` logs in the seeded organization owner.
- `signin-admin` logs in the seeded platform super admin.
- `signin-parking` logs in the seeded parking attendant.
- `signin-session` returns the current user from `get-session` with the bearer token.
- `signin-reject-bad-password` fails without creating a usable token.
- `signin-audience-parking` is rejected on staff property routes with the parking message.
- `signin-out` clears the session so `get-session` is empty or unauthorized.

## How to get to it (user POV)

- Staff web: login form posts to `POST /api/v1/auth/sign-in/email`.
- Parking terminal / native: same path; the client stores `set-auth-token` and sends `Authorization: Bearer`.
- Any client: `GET /api/v1/auth/get-session` to restore a session; `POST /api/v1/auth/sign-out` to leave.

## Driving it with verify.mjs

Preconditions:

- Doctor reports the instance is worth driving.
- Seeded accounts exist (`admin@leaseting.com`, `admin@icarusautomation.com`, `parkingattendant@leaseting.com`).
- Passwords come from `SEED_PASSWORD` / `SEED_PARKING_PASSWORD` in `.env`, falling back to `admin123` / `parking123`.

- **Staff login.** Sign in as the organization owner. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs sign-in --as staff --out .cursor/skills/verify-leaseting-api/evidence/sign-in/staff.json`. Exit 0. Evidence status is 200. Printed `email` is `admin@leaseting.com` and `userId` is a UUID.
- **Session read.** Load the session. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET /api/v1/auth/get-session --as staff --out .cursor/skills/verify-leaseting-api/evidence/sign-in/session.json`. HTTP 200. Body `user.email` is `admin@leaseting.com`. `session.activeOrganizationId` is a UUID.
- **Bad password.** Post a wrong password without the harness account table. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request POST /api/v1/auth/sign-in/email --json email=admin@leaseting.com --json password=not-the-password --expect-status 401 --out .cursor/skills/verify-leaseting-api/evidence/sign-in/bad-password.json`. Status is 401. No usable `set-auth-token` in the redacted evidence (absent or empty).
- **Parking login.** Sign in as the gate attendant. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs sign-in --as parking --out .cursor/skills/verify-leaseting-api/evidence/sign-in/parking.json`. Exit 0. Email is `parkingattendant@leaseting.com`.
- **Audience rejection.** Use the parking token on a staff list. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET /api/v1/properties --as parking --expect-status 403 --out .cursor/skills/verify-leaseting-api/evidence/sign-in/parking-forbidden.json`. HTTP 403. `message` is `Insufficient permissions`. The client-facing audience string is on `GET /api/v1/users/me --as parking` (`audience` `parking`), not on this 403.
- **Super admin.** Sign in as the platform operator. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs sign-in --as admin --out .cursor/skills/verify-leaseting-api/evidence/sign-in/admin.json`. Exit 0. Email is `admin@icarusautomation.com`.
- **Sign out.** End the staff session. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs sign-out --as staff` then `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET /api/v1/auth/get-session --as staff --out .cursor/skills/verify-leaseting-api/evidence/sign-in/after-sign-out.json`. HTTP 200 and body `null`. The harness keeps the old bearer token so this request still hits the API. Sign in again if a later feature in the same run needs staff.
- **Proof.** Keep `staff.json` and `session.json`. Together they show the sign-in request succeeded and a later `get-session` returned the same email.

## Gotchas

- README still lists `admin@geoplan.ph`. That account is not the seed. Use `prisma/seeds/accounts.ts`.
- Prefer `--json k=v` or `--body-file` over `--body '{...}'`. PowerShell eats JSON quotes and Better Auth then returns `Invalid JSON in request body`.
- `GET /api/v1/properties` with a parking session returns 403 `Insufficient permissions` because `@OrgRoles` runs first. The dedicated copy `Use the Leaseting Parking Terminal.` appears only on staff routes that rely on `AudienceGuard` without that role list.
- Auth bodies are not wrapped in `{ message: "Success", data }`.
- `VERIFY_ORIGIN` defaults to `http://localhost:4200` (staff web). A CSRF/origin rejection means trusted origins did not include the Origin header.
- `sign-up/email` is disabled. A 403/400 there is expected and is not a sign-in failure.
- Bearer tokens are the native-client path. Do not require browser cookies for this API proof.
- Rate limiting: repeated failed sign-in in a tight loop can 429. Space retries.
