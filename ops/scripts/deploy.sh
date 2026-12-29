#!/usr/bin/env bash
# `make deploy`: test, build and ship the committed tree to this Mac, check the public site serves it, and put the
# previous binary back if it does not. Needs the one-time `sudo ops/scripts/install.sh --allow-deploy`.
set -euo pipefail
cd "$(dirname "$0")/../.."
UPDATE=/usr/local/libexec/beamapp/update-binary
SITE=https://beam.ashwinsathian.com
BIN=/usr/local/bin/beamapp

stop() { echo "deploy: $*" >&2; exit 1; }
[[ -z "$(git status --porcelain)" ]] || stop "commit or stash first: the running version must name a commit"
sudo -n -l "$UPDATE" >/dev/null 2>&1 ||
  stop "macOS will ask for a password. Run once in a terminal: make build && sudo ops/scripts/install.sh --allow-deploy"

make ci
make build
[[ -z "$(git status --porcelain)" ]] || stop "the checks or the build changed tracked files; commit them first"
version="$(bin/beamapp version)"
asset="$(grep -oE '/assets/app-[^"]+\.js' server/internal/web/dist/index.html | sed -n 1p)"
[[ -n "$asset" ]] || stop "no app script in the built index.html"

previous="$(mktemp)"
trap 'rm -f "$previous"' EXIT
cp "$BIN" "$previous"
sudo -n "$UPDATE" <bin/beamapp # restarts, checks healthz on this Mac, rolls back by itself

live() {
  local page # captured, not piped into grep -q: with pipefail a match can count as a failure and undo a good deploy
  [[ "$("$BIN" version)" == "$version" ]] &&
    [[ "$(curl -fsS --max-time 10 "$SITE/healthz")" == ok ]] &&
    page="$(curl -fsS --max-time 10 "$SITE/")" && [[ "$page" == *"$asset"* ]] &&
    curl -fsS --max-time 10 -o /dev/null "$SITE$asset"
}
for _ in $(seq 1 12); do
  if live 2>/dev/null; then
    echo "deploy: $version is live at $SITE"
    exit 0
  fi
  sleep 5
done
echo "deploy: $SITE does not serve $version; putting the previous binary back" >&2
sudo -n "$UPDATE" <"$previous"
stop "rolled back. If the site was already down, see docs/ops/runbook.md, Host down (tunnel)"
