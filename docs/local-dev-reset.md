# Local dev reset — agent checklist

Purpose-built for an AI agent to run unattended. Assumes: Postgres installed
and running locally, no port conflicts, `.env` already filled in (see
`.env.example`). If any of those aren't true, stop and ask — don't try to
install/start Postgres or edit `.env` secrets yourself.

Scope: **local dev only.** Never run these commands against a non-local
`DATABASE_URL` (staging/prod).

## Steps

1. `bun install` — only if `node_modules` is missing or `package.json` changed.
2. `bun x prisma migrate reset --force` — drops the local DB, reapplies all
   migrations, auto-seeds the base accounts (`prisma/seeds/index.ts`); add
   `bun run db:seed:prod` for the opening portfolio. `--force` skips the
   interactive confirmation;
   this is pre-authorized for local dev by this doc, so don't ask before
   running it.
3. `bun run db:setup-app-role` — re-grants the `app_user` role (its grants are
   per-database, so step 2 wipes them). Requires `APP_USER_DB_PASSWORD` in
   `.env`.
4. `bun run start:dev` — run in background (long-lived process, don't block
   on it). Tail its output only long enough to confirm it booted (Nest
   startup log, no crash/stack trace) — do not call endpoints, run tests, or
   otherwise exercise the API. The user tests it themselves.
5. Report: what ran, whether the server came up clean, and the port it's
   listening on. Stop there.

## If something fails

- Migration/grant errors: report the exact error, don't retry blindly.
- Server crashes on boot: report the stack trace, don't attempt fixes unless
  asked.
