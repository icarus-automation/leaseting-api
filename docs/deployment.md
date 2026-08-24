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
nano .env                 # paste the block below, then fill it in
chmod 600 .env
```

`openssl rand -hex 32` for the three blanks. Hex for the DB passwords —
compose interpolates them into a connection URL, so `@ : /` would split it.
`PROXY_NETWORK` is the network Caddy is on:
`docker inspect caddy -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}}{{"\n"}}{{end}}'`.

```ini
PROXY_NETWORK=
IMAGE_TAG=latest

POSTGRES_DB=leaseting
APP_DB_USER=leaseting
POSTGRES_SUPERUSER_PASSWORD=
APP_DB_PASSWORD=

NODE_ENV=production
APP_URL=https://api.leaseting.com
PORT=8000

BETTER_AUTH_SECRET=
SEED_PASSWORD=
CORS_ALLOWED_ORIGINS=https://leaseting.com

R2_ACCOUNT_ID=
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
R2_BUCKET=leaseting-media

SEMAPHORE_API_KEY=
SEMAPHORE_SENDER_NAME=

DEEPSEEK_API_KEY=
OPENROUTER_API_KEY=
OPENROUTER_MODEL=google/gemini-2.5-flash

KIT_MODEL_ROUTER=deepseek:deepseek-chat
KIT_MODEL_CHAT=deepseek:deepseek-chat
KIT_MODEL_DOCUMENT=deepseek:deepseek-chat
KIT_MODEL_FLAVOR=deepseek:deepseek-chat
```

No `DATABASE_URL` — compose builds it from the four DB values. The R2 token
must have **write** access to `leaseting-media`; a read-only one boots fine
and fails on the first upload. Semaphore and the AI keys are optional; those
features gate off when blank.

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

```bash
docker compose exec api node dist/prisma/seeds/prod.js
```

Writes no files — R2 is untouched, so the seed does not depend on it being
configured. The floor gets no plan image; upload one for Brickstone's Ground
Floor through the app.

The eight unit outlines are seeded already mapped, positioned for
`prisma/assets/sample-floor.png` **fitted to 16:9** — the whole drawing padded
left and right, not cropped. `planX` in `prisma/seeds/support.ts` documents the
arithmetic. Upload a tighter crop or a different drawing and the outlines land
in the wrong places; re-map the eight units in the app if so.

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