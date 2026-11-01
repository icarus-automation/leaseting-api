# Current user

Current user is how a signed-in client learns who is in the session, which app audience it belongs to, and (for staff) which users exist.

## Sub-features

- `me-staff` returns the owner profile with `audience` `staff` and an organization role `owner`.
- `me-parking` returns `audience` `parking` so the staff web client can reject the session.
- `users-list` lists users for a staff member.
- `users-by-id` returns one user by UUID.
- `users-unauthenticated` rejects `/users/me` without a token.

## How to get to it (user POV)

- After login, every client calls `GET /api/v1/users/me`.
- Staff directory: `GET /api/v1/users` and `GET /api/v1/users/:id`.

## Driving it with verify.mjs

Preconditions:

- Doctor reports the instance is worth driving.
- A staff session exists (`sign-in --as staff`). For `me-parking`, a parking session exists too.

- **Unauthenticated me.** Call me with no token. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET /api/v1/users/me --out .cursor/skills/verify-leaseting-api/evidence/current-user/unauthenticated.json`. HTTP 401.
- **Staff me.** Read the owner. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET /api/v1/users/me --as staff --out .cursor/skills/verify-leaseting-api/evidence/current-user/me-staff.json`. HTTP 200. Unwrapped `email` is `admin@leaseting.com`, `organizationRole` is `owner`, `audience` is `staff`.
- **User list.** Open the staff directory. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET /api/v1/users --as staff --out .cursor/skills/verify-leaseting-api/evidence/current-user/list.json`. HTTP 200. The array includes `admin@leaseting.com`.
- **User by id.** Reuse `id` from `me-staff`. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET /api/v1/users/<id> --as staff --out .cursor/skills/verify-leaseting-api/evidence/current-user/by-id.json`. HTTP 200. `email` matches.
- **Parking me.** Read the attendant profile. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET /api/v1/users/me --as parking --out .cursor/skills/verify-leaseting-api/evidence/current-user/me-parking.json`. HTTP 200. `audience` is `parking`, `organizationRole` is `parking_attendant`.
- **Proof.** Keep `me-staff.json`. It must show the same email as sign-in and `audience` `staff`.

## Gotchas

- `/users/me` is allowed for resident and parking audiences on purpose so the wrong app can detect the mismatch. A 200 from parking on `/users/me` is success; a 200 from parking on `/users` or `/properties` is a bug.
- Super admin `GET /api/v1/users` is gated by organization roles `owner|admin|member`. The platform admin may 403 here; that is not a staff-directory failure. Use `--as staff`.
- List items are full `User` rows. Evidence redaction does not strip emails; do not commit evidence.
- `/users/:id` must be a UUID or the parse pipe returns 400.
