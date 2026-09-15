# Internal organizations

Internal organizations is the operator-only Postman path to see every organization and to provision a new one with its first owner. Staff members of a tenant cannot use it.

## Sub-features

- `internal-list` returns organizations for the platform super admin.
- `internal-forbidden-staff` rejects the seeded owner.
- `internal-unauthenticated` rejects a missing session.
- `internal-create` provisions a uniquely slugged org plus owner (optional; durable leftover).

## How to get to it (user POV)

- Operator Postman: `GET /api/v1/internal/organizations` and `POST /api/v1/internal/organizations`.
- Add a user to an existing org: `POST /api/v1/internal/organizations/:organizationId/users`.
- There is no self-service sign-up and no staff UI in this repo for these routes.

## Driving it with verify.mjs

Preconditions:

- Doctor reports the instance is worth driving.
- Super-admin session exists (`sign-in --as admin`).
- For `internal-forbidden-staff`, a staff session exists too.
- Do **not** create an organization unless you are proving `internal-create`. There is no delete route. If you create, slug and email must be unique `verify-*` values.

- **Unauthenticated.** List orgs with no token. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET /api/v1/internal/organizations --out .cursor/skills/verify-leaseting-api/evidence/internal-organizations/unauthenticated.json`. HTTP 401.
- **Staff forbidden.** Use the owner token. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET /api/v1/internal/organizations --as staff --out .cursor/skills/verify-leaseting-api/evidence/internal-organizations/staff-forbidden.json`. HTTP 403.
- **List.** Use the super admin. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET /api/v1/internal/organizations --as admin --out .cursor/skills/verify-leaseting-api/evidence/internal-organizations/list.json`. HTTP 200. The array includes slug `icarus-automation` (name `Icarus.Automation`).
- **Create (optional).** Provision a disposable org. Write a JSON file (nested `admin` cannot go through `--json`). Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request POST /api/v1/internal/organizations --as admin --body-file .cursor/skills/verify-leaseting-api/runtime/create-org.json --out .cursor/skills/verify-leaseting-api/evidence/internal-organizations/create.json`. HTTP 201 or 200. Unwrapped `organization.slug` matches the file. Confirm with a second list that the slug appears. Do not create unless this sub-feature is in scope; there is no delete route.
- **Proof.** Keep `list.json` and `staff-forbidden.json`. They show the operator can list tenants and an ordinary owner cannot. Attach `create.json` only when `internal-create` was in scope.

## Gotchas

- `@Roles(['admin'])` is the Better Auth **system** role on `user.role`, not the organization role `admin`. `ops@leaseting.com` is an org admin and will 403 here.
- Creating an org also seeds default property types and charge items for that tenant. That is expected. It cannot be undone through the API.
- Duplicate slug or email returns 409. Pick a new `verify-` suffix; do not retry the same body.
- Password in `--body` is redacted in evidence. The live database still has the account — use a unique email so it cannot collide with real users.
