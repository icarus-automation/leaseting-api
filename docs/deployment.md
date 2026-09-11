# Deployment — api.leaseting.com

## 1. Push and let CI build

Push to `main` → GitHub Actions runs the tests and pushes an image to GHCR →
you pull it on the VPS. The API container runs migrations itself on every boot.

## 2. Cloudflare DNS

In the `leaseting.com` zone:

| Type | Name | Content | Proxy |
| --- | --- | --- | --- |
| A | `api` | your VPS IP | **DNS only (grey)** |

## 3. VPS files

```bash
mkdir -p ~/docker-apps/leaseting-api && cd ~/docker-apps/leaseting-api
nano docker-compose.yml   # paste the repo's docker-compose.yml verbatim
nano .env                 # paste the repo's .env
chmod 600 .env
```

## 4. Log in to GHCR

if not logged in

```bash
docker login ghcr.io
```

## 5. Start it

```bash
cd ~/docker-apps/leaseting-api
docker compose pull
docker compose up -d
docker compose logs -f api
```

Then confirm from inside the box:

```bash
docker compose exec api node -e "fetch('http://127.0.0.1:8000/api/v1/health').then(r=>r.text()).then(console.log)"
```

## 6. Seed

Required base accounts:

```bash
docker compose exec api bun run seed:base
```

Full production demo data:

```bash
docker compose exec api bun run seed:prod
```

Writes no files — R2 is untouched, so the seed does not depend on it being
configured. The floor gets no plan image; upload one for Brickstone's Ground
Floor through the app.

The eight unit outlines are seeded already mapped, positioned for
`prisma/assets/sample-floor.png` **fitted to 16:9** — the whole drawing padded
left and right, not cropped. `planX` in `prisma/seeds/support.ts` documents the
arithmetic. Upload a tighter crop or a different drawing and the outlines land
in the wrong places; re-map the eight units in the app if so.

## 7. Intentionally reset disposable data

`migrate reset` deletes every database record. Do not use it when data must survive.

Prisma 7 does not run the configured seed automatically after a reset. For a
disposable production/demo database, reset it and then run the production seed:

```bash
docker compose exec api bun x prisma migrate reset
docker compose exec api bun run seed:prod
```

`seed:prod` includes the base accounts. Use `seed:base` instead when only those
accounts are required.

`docker compose exec` expects the service name before the command. The service is
`api`. For a direct Prisma command:

```bash
docker compose exec api bun x prisma migrate status
```

## 8. Caddy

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