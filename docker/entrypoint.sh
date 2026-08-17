#!/bin/sh
# Every boot: make sure the app role owns the database, apply pending
# migrations, then hand PID 1 to the server. Both steps are idempotent, and
# `set -e` means a failure stops the container instead of starting an API on a
# half-migrated schema — the restart policy retries, the logs say why.
set -e

if [ -n "$ADMIN_DATABASE_URL" ]; then
  node dist/scripts/ensure-owner-role.js
fi

# Called by path rather than through node_modules/.bin: those are symlinks bun
# wrote in another stage, and this does not depend on them surviving the copy.
node node_modules/prisma/build/index.js migrate deploy

exec "$@"
