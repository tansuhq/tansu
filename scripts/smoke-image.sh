#!/bin/sh
# Smoke test for the container image (M1-09, ADR 0016): run it on a fresh
# volume, wait for /health and the HEALTHCHECK, then check that the process
# runs as uid 1000 and can write /data. Usage: scripts/smoke-image.sh <image>
set -eu

image="${1:?usage: smoke-image.sh <image>}"
name="tansu-smoke-$$"
volume="tansu-smoke-$$"
port="${SMOKE_PORT:-7070}"

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then docker logs "$name" 2>&1 | tail -n 50 || true; fi
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT

fail() {
  echo "smoke: $1" >&2
  exit 1
}

docker run -d --name "$name" -v "$volume:/data" -p "127.0.0.1:$port:7070" "$image" >/dev/null

# /health from the host, through the published port.
i=0
until curl -fsS "http://127.0.0.1:$port/health" >/dev/null 2>&1; do
  i=$((i + 1))
  [ "$i" -le 60 ] || fail "/health did not answer within 60 s"
  sleep 1
done
echo "smoke: /health answers"

# /ready says 503 until the plugins are loaded, which /health does not wait for.
i=0
until curl -fsS "http://127.0.0.1:$port/ready" >/dev/null 2>&1; do
  i=$((i + 1))
  [ "$i" -le 60 ] || fail "/ready did not answer 200 within 60 s"
  sleep 1
done
echo "smoke: /ready answers"

# The image's own HEALTHCHECK must agree.
i=0
until [ "$(docker inspect -f '{{.State.Health.Status}}' "$name")" = healthy ]; do
  i=$((i + 1))
  [ "$i" -le 60 ] || fail "HEALTHCHECK did not report healthy within 60 s"
  sleep 1
done
echo "smoke: HEALTHCHECK reports healthy"

# Every process in the container runs as uid 1000, PID 1 included.
uids="$(docker exec "$name" sh -c 'for d in /proc/[0-9]*; do awk "/^Uid:/ {print \$2}" "$d/status"; done' | sort -u)"
[ "$uids" = 1000 ] || fail "processes run as uid(s) $(echo "$uids" | tr '\n' ' '), expected only 1000"
echo "smoke: every process runs as uid 1000"

docker exec "$name" sh -c 'touch /data/.smoke && rm /data/.smoke' || fail "/data is not writable"
docker exec "$name" test -f /data/tansu.sqlite || fail "/data/tansu.sqlite was not created"
echo "smoke: /data is writable and holds the database"

# The standard plugins loaded from /app/plugins: the server records each boot's outcome.
ready="$(docker exec "$name" node -e '
  const db = new (require("node:sqlite").DatabaseSync)("/data/tansu.sqlite", { readOnly: true });
  const rows = db.prepare("SELECT plugin_id, state FROM _tansu_plugins WHERE source = ? ORDER BY plugin_id").all("standard");
  console.log(rows.map((r) => r.plugin_id + ":" + r.state).join(" "));
')"
[ "$ready" = "country-it:ready csv:ready debts:ready expenses:ready fi:ready google-sheets:ready greeting-consumer:ready greeting-provider:ready income:ready investments:ready net-worth:ready yahoo-prices:ready" ] || fail "standard plugins: got '$ready'"
echo "smoke: the standard plugins are ready"
