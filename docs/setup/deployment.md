# Deployment — api.leaseting.com

Push to `main` → GitHub Actions runs the tests and pushes an image to GHCR →
you pull it on the VPS. The API container runs migrations itself on every boot.

- Image: `ghcr.io/icarus-automation/leaseting-api:latest` (private)
- VPS path: `/docker-apps/leaseting-api`
- Containers: `leaseting-api` (port 8000, no published ports), `leaseting-postgres`
- TLS: your existing Caddy, reaching the API by container name

## 1. Push and let CI build

```bash
git push origin main
```

Watch it at **Actions → build-image**. The `test` job must pass before the image
is built. When it's green, the package is at
`github.com/orgs/icarus-automation/packages` — private, tagged `latest` and
`sha-<short>`.

## 2. Cloudflare DNS

In the `leaseting.com` zone:

| Type | Name | Content | Proxy |
| --- | --- | --- | --- |
| A | `api` | your VPS IP | **DNS only (grey)** |

Grey cloud first — Caddy needs a direct HTTP-01 challenge to issue the
certificate. Once `https://api.leaseting.com` answers, you can switch it to
proxied (orange) if you also set SSL/TLS mode to **Full (strict)**.

## 3. VPS files

```bash
mkdir -p ~/docker-apps/leaseting-api && cd ~/docker-apps/leaseting-api
nano docker-compose.yml   # paste the repo's docker-compose.yml verbatim
nano .env                 # paste .env.production.example, then fill it in
chmod 600 .env
```

Fill in `.env`:

```bash
openssl rand -hex 32   # run 3x: POSTGRES_SUPERUSER_PASSWORD, APP_DB_PASSWORD,
                       # BETTER_AUTH_SECRET
```

Use hex for the two DB passwords — they get interpolated into a connection URL,
so `@ : /` would break it. `SEED_PASSWORD` is one you'll actually type at the
login screen, so pick something strong but human, and change it after first login.

`PROXY_NETWORK` is the docker network your Caddy container sits on:

```bash
docker inspect caddy -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}}{{"\n"}}{{end}}'
```

(Replace `caddy` with its actual container name — `docker ps` will show it.)
That value is what makes `reverse_proxy leaseting-api:8000` resolve.

`CORS_ALLOWED_ORIGINS` is `https://leaseting.com` — exact origins, comma
separated, no trailing slash. Anything not in that list is rejected both by
CORS and by Better Auth's trusted-origin check, so add `https://www.leaseting.com`
too if Vercel serves the www host rather than redirecting it.

## 4. Log in to GHCR

The package is private, so the VPS needs a read token. On GitHub: **Settings →
Developer settings → Personal access tokens → Tokens (classic)**, scope
`read:packages`.

```bash
echo '<PAT>' | docker login ghcr.io -u <your-github-username> --password-stdin
```

Once per VPS — the credential is stored in `~/.docker/config.json`.

## 5. Start it

```bash
cd ~/docker-apps/leaseting-api
docker compose pull
docker compose up -d
docker compose logs -f api
```

Expected in the log, in order:

```
Role "leaseting" created.
Role "leaseting" now owns database "leaseting" and its public schema.
... N migrations applied
[NestApplication] Nest application successfully started
```

Then confirm from inside the box:

```bash
docker compose exec api node -e "fetch('http://127.0.0.1:8000/api/v1/health').then(r=>r.text()).then(console.log)"
```

## 6. Seed

```bash
docker compose exec api node dist/prisma/seed-prod.js
```

Two halves, both skip whatever already exists, so re-running after a redeploy
is a no-op:

- **Accounts** — platform super admin (`admin@icarusautomation.com`) and the
  Icarus.Automation org with its owner (`acegabriel0809@gmail.com`). Both take
  `SEED_PASSWORD` from `.env`. Change them after first login.
- **Opening portfolio** — Brickstone Boarding House on its real floor plan
  (uploaded to R2), eight mapped units, five tenancies and two months of
  trading: one settled, one overdue and chased through the SMS ladder, one
  part payment, one lease expiring inside two weeks, next month's rent raised
  but not yet due, and three vacancies.

Further organizations should be created through the internal onboarding
endpoints rather than the seed — those also create the org's starter property
types.

## 7. Caddy

Add to your Caddyfile:

```
api.leaseting.com {
        encode zstd gzip
        reverse_proxy leaseting-api:8000
}
```

```bash
docker exec caddy caddy reload --config /etc/caddy/Caddyfile
curl -i https://api.leaseting.com/api/v1/health
```

`{"status":"ok",...}` means done. First request may take a few seconds while
Caddy fetches the certificate.

## 8. Point the frontend at it

On Vercel: API base URL `https://api.leaseting.com`, and every request must send
`credentials: 'include'` — the session is a cookie set by the API domain
(`SameSite=None; Secure`, which is why HTTPS is required on both ends).

---

## Every deploy after this

```bash
git push origin main            # wait for the Actions build to go green
cd ~/docker-apps/leaseting-api
docker compose pull && docker compose up -d
docker image prune -f
```

Migrations run automatically at boot. Changing `.env` needs the same
`docker compose up -d` to take effect. The VPS copy of `docker-compose.yml` is a
paste, not a checkout — when that file changes in the repo, re-paste it before
the next `up -d`.

## Rollback

```bash
sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=sha-1a2b3c4/' .env   # tag from the Actions run
docker compose pull && docker compose up -d
```

Code rolls back; migrations do not. An image older than the current schema only
works if its migrations are a prefix of what's applied.

## Backups

```bash
docker compose exec -T postgres pg_dump -U postgres leaseting | gzip > leaseting-$(date +%F).sql.gz
```

Nightly, via `crontab -e`:

```
0 3 * * * cd /home/ace/docker-apps/leaseting-api && docker compose exec -T postgres pg_dump -U postgres leaseting | gzip > /home/ace/backups/leaseting-$(date +\%F).sql.gz
```

Restore:

```bash
gunzip -c leaseting-2026-08-16.sql.gz | docker compose exec -T postgres psql -U postgres leaseting
```

## Row level security in production

Unlike local dev, the app does **not** connect as a superuser. On every boot the
entrypoint runs `ensure-owner-role`, which creates the `leaseting` role as
`NOSUPERUSER NOBYPASSRLS` and makes it the owner of the database and the public
schema. Since every tenant table is `FORCE ROW LEVEL SECURITY`, the policies
apply to that role too — a query that reaches the DB without
`app.current_org_id` set returns zero rows instead of another org's data.

Consequence worth knowing: a service that touches a tenant-owned table through
plain `PrismaService` will silently see nothing in production while working
locally. Use `TenantPrismaService`, `withTenantContext` or
`runInTenantTransaction`. See `docs/setup/rls-local-setup.md`.

Verify it is actually on:

```bash
docker compose exec postgres psql -U postgres -d leaseting \
  -c "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname='leaseting';" \
  -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname='public' AND c.relrowsecurity AND c.relforcerowsecurity;"
```

Both role flags must be `f`, and the count must be 18.

## When something breaks

**`docker compose up` errors on `PROXY_NETWORK`** — the variable is unset or the
network name is wrong. `docker network ls`.

**API restarts in a loop** — `docker compose logs api`. Almost always a bad
`DATABASE_URL` (a non-hex password broke the URL) or a missing required env var;
`env.config.ts` prints exactly which key failed validation and exits.

**`Error: P1001: Can't reach database`** — Postgres didn't pass its healthcheck.
`docker compose logs postgres`.

**Caddy 502** — the API isn't on the proxy network. Confirm with
`docker inspect leaseting-api -f '{{json .NetworkSettings.Networks}}'`.

**CORS / login fails from the frontend** — the origin isn't in
`CORS_ALLOWED_ORIGINS`, or the frontend isn't sending `credentials: 'include'`.

**Empty lists everywhere for a logged-in user** — the session has no active
organization, so RLS matches nothing. Check the `members` row exists for that user.
