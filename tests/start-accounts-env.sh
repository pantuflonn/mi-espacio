#!/usr/bin/env bash
# Starts what tests/e2e/accounts.test.ts (and the profile/connections browser tests) need: the
# fake Google (4010), the fake Discord/Steam (4020) and the app in local mode with accounts on
# (3400), with a throwaway data folder. Needs `npm run build` first. Stop with: kill $(cat …pids)
set -euo pipefail
cd "$(dirname "$0")/.."
DATA="${DATA_DIR:-$(mktemp -d)}"
PIDS="${PIDS_FILE:-$DATA/pids}"
export GOOGLE_CLIENT_ID=fake-client.apps.googleusercontent.com GOOGLE_CLIENT_SECRET=fake-secret
export DISCORD_CLIENT_ID=fake-discord DISCORD_CLIENT_SECRET=fake-discord-secret
PORT=4010 node --import tsx tests/fake-google/drive-server.ts > "$DATA/fake-google.log" 2>&1 & echo $! >> "$PIDS"
PORT=4020 node --import tsx tests/fake-services/server.ts > "$DATA/fake-services.log" 2>&1 & echo $! >> "$PIDS"
env STORAGE_MODE=local ALLOW_LOCAL_MODE=1 DATA_DIR="$DATA/app" APP_URL=http://localhost:3400 \
  ALLOWED_EMAILS=ana@example.com,bruno@example.com,carla@example.com \
  GOOGLE_AUTH_URL=http://127.0.0.1:4010/auth GOOGLE_API_BASE=http://127.0.0.1:4010 GMAIL_API_BASE=http://127.0.0.1:4010 \
  GOOGLE_OAUTH_TOKEN_URL=http://127.0.0.1:4010/token GOOGLE_USERINFO_URL=http://127.0.0.1:4010/userinfo GOOGLE_REVOKE_URL=http://127.0.0.1:4010/revoke \
  DISCORD_AUTH_URL=http://127.0.0.1:4020/discord/oauth2/authorize DISCORD_API_BASE=http://127.0.0.1:4020/discord/api DISCORD_ISSUER=http://127.0.0.1:4020 \
  STEAM_OPENID_URL=http://127.0.0.1:4020/steam/openid/login STEAM_COMMUNITY_BASE=http://127.0.0.1:4020/steam/community STEAM_API_BASE=http://127.0.0.1:4020/steam/api \
  node node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3400 > "$DATA/app.log" 2>&1 & echo $! >> "$PIDS"
for _ in $(seq 1 60); do curl -sf http://localhost:3400/api/health > /dev/null && break; sleep 1; done
echo "listo: datos en $DATA, procesos en $PIDS"
