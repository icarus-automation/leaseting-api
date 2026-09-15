# Health

Health tells any caller, without a session, whether the API process is up and whether it can ping PostgreSQL.

## Sub-features

- `health-liveness` returns HTTP 200 when the process and database are up.
- `health-public` succeeds with no `Authorization` header.
- `health-down` is a 503 (or connection failure) when the database probe fails; do not treat a hang as success.

## How to get to it (user POV)

- Open `GET /api/v1/health` (load balancer, `curl`, frontend boot, Docker healthcheck).

## Driving it with verify.mjs

Preconditions:

- This run launched the API (or `doctor` reports `worthDriving: true`).
- No session is required.

- **Liveness.** Ask whether the API is up. Run `bun .cursor/skills/verify-leaseting-api/scripts/verify.mjs request GET /api/v1/health --out .cursor/skills/verify-leaseting-api/evidence/health/liveness.json`. HTTP 200. Unwrapped body has `status` `"ok"` and database status `"up"`.
- **Unauthenticated.** Send the same request without `--as`. The status stays 200; the route is public.
- **Proof.** Keep `evidence/health/liveness.json`. It must show method `GET`, path ending in `/api/v1/health`, status 200, and database `"up"`.

## Gotchas

- The Success envelope wraps Terminus output, so the probe fields sit at `body.data.status` in the evidence file, not at the top level.
- Health is skip-throttled. A 429 on this path means you are not hitting this process.
- Docker Compose probes `http://127.0.0.1:8000/api/v1/health` inside the API container; locally use `127.0.0.1` as well, not a public hostname.
