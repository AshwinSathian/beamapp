#!/usr/bin/env bash
# `make deploy`: ship origin/main to this Mac, whatever is checked out here. That commit's own copy of this script runs
# in a temporary worktree: it tests, builds, installs, checks the public site serves the build, and puts the previous
# binary back if it does not. Needs the one-time `sudo ops/scripts/install.sh --allow-deploy`.
set -euo pipefail
cd "$(dirname "$0")/../.."
UPDATE=/usr/local/libexec/beamapp/update-binary
SITE=https://beam.ashwinsathian.com
BIN=/usr/local/bin/beamapp
PREV=/usr/local/libexec/beamapp/beamapp.prev

stop() { echo "deploy: $*" >&2; exit 1; }
sudo -n -l "$UPDATE" >/dev/null 2>&1 ||
  stop "macOS will ask for a password. Run once in a terminal: make build && sudo ops/scripts/install.sh --allow-deploy"

if [[ "${1:-}" != --this-checkout ]]; then
  git fetch --quiet origin main
  sha="$(git rev-parse FETCH_HEAD)"
  [[ -z "$(git status --porcelain)$(git rev-list "$sha..HEAD")" ]] ||
    echo "deploy: this checkout has changes that are not on main. They are not in this deploy"
  echo "deploy: origin/main, $sha"
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"; git worktree prune' EXIT
  git worktree add --quiet --detach "$tmp/beamapp" "$sha"
  make -C "$tmp/beamapp" setup
  bash "$tmp/beamapp/ops/scripts/deploy.sh" --this-checkout
  exit
fi

make ci
make build
[[ -z "$(git status --porcelain)" ]] || stop "the checks or the build changed tracked files, so the build is not the commit"
version="$(bin/beamapp version)"
asset="$(grep -oE '/assets/app-[^"]+\.js' server/internal/web/dist/index.html | sed -n 1p)"
[[ -n "$asset" ]] || stop "no app script in the built index.html"

# Any answer will do, even an error page: this only rules out a network fault here, which would look like a bad deploy.
curl -q -sS --max-time 10 -o /dev/null "$SITE/healthz" || stop "cannot reach $SITE from here, so a deploy could not be checked"
sudo -n "$UPDATE" <bin/beamapp # restarts, checks healthz on this Mac, rolls back by itself

live() {
  local page # captured, not piped into grep -q: with pipefail a match can count as a failure and undo a good deploy
  [[ "$("$BIN" version)" == "$version" ]] &&
    [[ "$(curl -q -fsS --max-time 10 "$SITE/healthz")" == ok ]] &&
    page="$(curl -q -fsS --max-time 10 "$SITE/")" && [[ "$page" == *"$asset"* ]] &&
    curl -q -fsS --max-time 10 -o /dev/null "$SITE$asset"
}
for _ in $(seq 1 12); do
  if live 2>/dev/null; then
    echo "deploy: $version is live at $SITE"
    exit 0
  fi
  sleep 5
done
# Undo only what this run did. $PREV is what update-binary replaced, so it is the version just before the installed one.
[[ "$("$BIN" version)" == "$version" ]] || stop "$("$BIN" version) is installed now, not $version: another deploy landed. Nothing rolled back"
rc=0; curl -q -sS --max-time 10 -o /dev/null "$SITE/healthz" || rc=$?
case $rc in 6 | 7 | 35) stop "cannot reach $SITE from here: $version stays, healthy on this Mac. Check the site" ;; esac
echo "deploy: $SITE does not serve $version; putting the previous binary back" >&2
sudo -n "$UPDATE" <"$PREV"
stop "rolled back. If the site was already down, see docs/ops/runbook.md, Host down (tunnel)"
