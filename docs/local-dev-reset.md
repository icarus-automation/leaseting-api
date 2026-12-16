# Local dev reset — agent checklist

Purpose-built for an AI agent to run unattended. Assumes: Postgres installed
and running locally, no port conflicts, `.env` already filled in (see
`.env.example`). If any of those aren't true, stop and ask — don't try to
install/start Postgres or edit `.env` secrets yourself.

Scope: **local dev only.** Never run these commands against a non-local
`DATABASE_URL`. Production is never reset.

## Steps

1. `bun install` — only if `node_modules` is missing or `package.json` changed.
2. `bun x prisma migrate reset --force` — drops the local DB and reapplies all
   migrations. Prisma refuses it from an AI agent until the user consents in a
   new message; the refusal says how to pass that consent. Ask once, naming
   the database, and run it only after a yes.
3. `bun x prisma db seed` — the base accounts (`prisma/seeds/index.ts`).
   Prisma 7 does not seed on reset. Add `bun run db:seed:prod` for the opening
   portfolio.
4. `bun run db:setup-app-role` — re-grants the `app_user` role (its grants are
   per-database, so step 2 wipes them). Requires `APP_USER_DB_PASSWORD` in
   `.env`.
5. `bun run start:dev` — run in background (long-lived process, don't block
   on it). Tail its output only long enough to confirm it booted (Nest
   startup log, no crash/stack trace) — do not call endpoints, run tests, or
   otherwise exercise the API. The user tests it themselves.
6. Report: what ran, whether the server came up clean, and the port it's
   listening on. Stop there.

## If something fails

- Migration/grant errors: report the exact error, don't retry blindly.
- Server crashes on boot: report the stack trace, don't attempt fixes unless
  asked.
