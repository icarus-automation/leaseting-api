# Properties

Properties is the staff catalogue of buildings: list what the organization manages, add one, open it, and archive it when it has no active leases.

## Sub-features

- `properties-list` returns a paginated, unarchived list for the active organization.
- `properties-create` saves a named property with type, street, and city (no image).
- `properties-get` returns that property by id, including floors (empty when new).
- `properties-archive` hides it from the list without a hard delete.
- `properties-unauthenticated` rejects the list without a staff session.

## How to get to it (user POV)

- Staff web properties grid: `GET /api/v1/properties?page=1&limit=10`.
- Create property form (optional photo): `POST /api/v1/properties` as multipart.
- Property detail: `GET /api/v1/properties/:id`.
- Archive action: `DELETE /api/v1/properties/:id`.
- Type picker on the form: `GET /api/v1/property-types`.

## Driving it with verify.mjs

Preconditions:

- Doctor reports the instance is worth driving.
- Staff session exists (`sign-in --as staff`) with an active organization.
- At least one property type exists, or create `verify-type-<run>` first via `POST /api/v1/property-types`. If `GET /api/v1/property-types` is empty, the org was base-seeded without the portfolio; creating a type is part of this recipe, not a skip.
- No existing property is named `verify-building-<run>`.

- **Unauthenticated list.** List without a token. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET /api/v1/properties --out .cursor/skills/verify-leaseting-api/evidence/properties/unauthenticated.json`. HTTP 401.
- **List.** Open the grid. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET "/api/v1/properties?page=1&limit=10" --as staff --out .cursor/skills/verify-leaseting-api/evidence/properties/list-before.json`. HTTP 200. Unwrapped payload has `data` (array) and `meta` with `page` 1.
- **Types.** Load the picker. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET /api/v1/property-types --as staff --out .cursor/skills/verify-leaseting-api/evidence/properties/types.json`. HTTP 200. Take an unarchived type `id` (default names include `Apartment`). If the list is empty, `request POST /api/v1/property-types --as staff --json name=verify-type-<run>` and use the new id.
- **Create.** Submit the form without a photo. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request POST /api/v1/properties --as staff --form name=verify-building-<run> --form propertyTypeId=<type-id> --form addressLine=1 Verification Street --form city=Makati --out .cursor/skills/verify-leaseting-api/evidence/properties/create.json`. HTTP 201 or 200. Unwrapped `name` is `verify-building-<run>`. Save `id`.
- **Read.** Open the new property. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET /api/v1/properties/<id> --as staff --out .cursor/skills/verify-leaseting-api/evidence/properties/get.json`. HTTP 200. `name`, `addressLine`, and `city` match. `floors` is an array.
- **List contains it.** Reload the grid. Run the list command again with `--out .../list-after-create.json`. Some element of `data.data` has that `id` and name.
- **Archive.** Remove it from the grid. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request DELETE /api/v1/properties/<id> --as staff --out .cursor/skills/verify-leaseting-api/evidence/properties/archive.json`. HTTP 200. List again (`list-after-archive.json`): that `id` is absent.
- **Proof.** Keep `create.json`, `get.json`, and `list-after-archive.json`. They show the write, a second read, and the archive side effect.

## Gotchas

- Create is multipart. `--body` JSON will 400 with missing fields.
- Property names are unique per organization. Re-using `verify-building-<run>` without archiving first returns a conflict.
- Archive fails with 409 if the property still has an active lease. Use a fresh `verify-` property, not Brickstone from the prod seed.
- Skip the optional `image` file unless you intend to prove R2; missing R2 credentials fail the upload, not the JSON fields.
- Paginated evidence: items are `response.body.data.data`, not `response.body.data`.
- Super admin without an active org gets 403 on this controller. Use `--as staff`.
