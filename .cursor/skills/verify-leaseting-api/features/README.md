# Leaseting API verification map

This directory is the maintained source for verifying the user-facing HTTP behavior of the Leaseting API. Read the index before driving the app, then use the matching feature file as the recipe.

## Baseline preconditions

- Launch the API with `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs launch` so this run owns the process at `http://127.0.0.1:8000` (or the `--port` you passed).
- `.env` is already valid (`DATABASE_URL`, `BETTER_AUTH_SECRET`, R2 placeholders). Postgres `lease_linq` is migrated.
- Base seed accounts exist (`bunx prisma db seed` / `bun run db:seed`). Do not reset the database to obtain them.
- Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs doctor` and require `worthDriving: true`.
- Never drive an instance that was not started by this verification run.
- Prefix any created records with `verify-` so they are obvious in the shared local database.

## Driving conventions

- Start every recipe from the baseline state unless its preconditions say otherwise.
- Treat every path, method, and flag as literal.
- Authenticate with `verify.mjs sign-in --as staff|admin|parking`, then `request ... --as <same>`.
- Nested JSON lives under `data` after `message: "Success"`. Auth routes are not wrapped.
- Restore or archive `verify-` rows after a mutation. Do not remove proof artifacts during cleanup.

## Proof and skip reporting

- Capture the HTTP action and the resulting body, not only the status code.
- Mutation proof includes a later GET/list of the stored value.
- Record the feature id, `--as` audience, and entry point with every artifact under `.cursor/skills/verify-leaseting-api/evidence/<feature>/`.
- Report an unreachable path with the request and the unmet precondition.
- Do not report a skipped entry point as verified through a different path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with verify.mjs` starts with `Preconditions:` and uses labeled bullets that pair each user action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

Keep implementation details out of the map. Name only user paths, stable handles, required state, commands, and observable proof.

## Features

- [Health](./health.md) covers the public liveness probe and database ping.
- [Sign in](./sign-in.md) covers staff, super-admin, and parking login, session read, sign-out, and audience rejection.
- [Current user](./current-user.md) covers `/users/me` and the staff user directory.
- [Properties](./properties.md) covers listing, creating, reading, and archiving a property.
- [Internal organizations](./internal-organizations.md) covers super-admin org list and optional provisioning.
- [Late fees](./late-fees.md) covers the org late-fee rule and the session-org posting run.
