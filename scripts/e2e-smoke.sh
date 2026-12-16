#!/bin/sh
# The docker smoke test (M1-26): the image as a user meets it. Starts a
# closed Verdaccio registry, publishes the fixture plugin from
# e2e/fixtures to it, runs the image on a fresh volume with
# TANSU_NPM_REGISTRY pointing at the registry, and runs the Playwright test
# in e2e/ against it. Usage: scripts/e2e-smoke.sh <image>
set -eu

image="${1:?usage: e2e-smoke.sh <image>}"
# Verdaccio 6.11.4, pinned by the digest of its multi-arch index.
registry_image="mirror.gcr.io/verdaccio/verdaccio:6.11.4@sha256:12aa308710fae79576f9901bdcf5caf06dcb2abee52f6d6a25c2ee98fff32614"
id="tansu-e2e-$$"
port="${E2E_PORT:-7070}"
registry_port="${E2E_REGISTRY_PORT:-4873}"
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "e2e: tansu logs" >&2
    docker logs "$id-tansu" 2>&1 | tail -n 80 >&2 || true
    echo "e2e: registry logs" >&2
    docker logs "$id-registry" 2>&1 | tail -n 30 >&2 || true
  fi
  docker rm -f "$id-tansu" "$id-registry" >/dev/null 2>&1 || true
  docker volume rm "$id-data" >/dev/null 2>&1 || true
  docker network rm "$id" >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT

fail() {
  echo "e2e: $1" >&2
  exit 1
}

wait_for() {
  i=0
  until curl -fsS "$1" >/dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -le 60 ] || fail "$1 did not answer within 60 s"
    sleep 1
  done
}

docker network create "$id" >/dev/null

# The registry: reachable as http://registry:4873/ from Tansu, and on a
# loopback port from here to publish.
docker run -d --name "$id-registry" --network "$id" --network-alias registry \
  -v "$root/e2e/verdaccio/config.yaml:/verdaccio/conf/config.yaml:ro" \
  -p "127.0.0.1:$registry_port:4873" "$registry_image" >/dev/null
wait_for "http://127.0.0.1:$registry_port/-/ping"
echo "e2e: registry is up"

# A throwaway account (synthetic credentials), then the fixture, published
# with a userconfig of its own so no other npmrc is read or written.
token="$(curl -fsS -X PUT -H 'Content-Type: application/json' \
  -d '{"name":"e2e","password":"e2e-only-password"}' \
  "http://127.0.0.1:$registry_port/-/user/org.couchdb.user:e2e" | node -e 'process.stdin.on("data", (d) => console.log(JSON.parse(d).token))')"
[ -n "$token" ] || fail "the registry gave no token"
printf '//127.0.0.1:%s/:_authToken=%s\n' "$registry_port" "$token" >"$work/npmrc"
cp -R "$root/e2e/fixtures/tansu-plugin-e2e-fixture" "$work/fixture"
(cd "$work/fixture" && npm publish --ignore-scripts --userconfig "$work/npmrc" \
  --registry "http://127.0.0.1:$registry_port/" >/dev/null)
echo "e2e: fixture plugin published"

docker run -d --name "$id-tansu" --network "$id" -v "$id-data:/data" \
  -e TANSU_NPM_REGISTRY=http://registry:4873/ -p "127.0.0.1:$port:7070" "$image" >/dev/null
wait_for "http://127.0.0.1:$port/ready"
echo "e2e: tansu is ready"

E2E_BASE_URL="http://127.0.0.1:$port" npx --no-install playwright test --config "$root/e2e/playwright.config.ts"
