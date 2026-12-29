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

# Whoever read the output may be gone; a write that fails must not end the deploy. Not the builtin echo: macOS bash 3.2
# keeps text it could not write and puts it into the next $(...).
say() { /bin/echo "deploy: $*" 2>/dev/null || true; }
stop() { say "$*" >&2; exit 1; }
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
  # Runs a command in its own process group, passes a signal on to all of it and waits until it has ended: the
  # worktree goes only then. As TERM, because bash starts a background job with INT ignored.
  child="" stopped=""
  trap 'stopped=1; [[ -z "$child" ]] || kill -TERM -- "-$child" 2>/dev/null || true' INT TERM HUP
  trap : PIPE # bash reports the sleep that a signal ended; that must not end this script when nobody reads it
  attended() {
    perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or exit 127' "$@" &
    child=$!
    # Not a plain `wait`: in macOS bash 3.2 a second signal during it can leave it spinning for ever.
    while kill -0 "$child" 2>/dev/null; do /bin/sleep 0.5 || true; done
    wait "$child"
  }
  git worktree add --quiet --detach "$tmp/beamapp" "$sha"
  attended make -C "$tmp/beamapp" setup || stop "make setup failed or was stopped; nothing was installed"
  [[ -z "$stopped" ]] || stop "stopped by a signal; nothing was installed"
  attended bash "$tmp/beamapp/ops/scripts/deploy.sh" --this-checkout
  exit
fi

trap 'stop "stopped by a signal; nothing was installed"' INT TERM HUP

make ci
make build
[[ -z "$(git status --porcelain)" ]] || stop "the checks or the build changed tracked files, so the build is not the commit"
version="$(bin/beamapp version)"
asset="$(grep -oE '/assets/app-[^"]+\.js' server/internal/web/dist/index.html | sed -n 1p)"
[[ -n "$asset" ]] || stop "no app script in the built index.html"

# Any answer will do, even an error page: this only rules out a network fault here, which would look like a bad deploy.
curl -q -sS --max-time 10 -o /dev/null "$SITE/healthz" || stop "cannot reach $SITE from here, so a deploy could not be checked"
# From here on only a kill -9 stops it: without the check and the way back, nobody knows whether what is live works.
say "from here INT, TERM and HUP are ignored: it keeps checking until $version is live or rolled back"
trap '' INT TERM HUP PIPE
# Restarts, checks healthz on this Mac, rolls back by itself. It writes to this script, because it would end half-way
# if nobody read its output any more.
update() { local out rc=0; out="$(sudo -n "$UPDATE" 2>&1)" || rc=$?; say "$out"; return $rc; }
update <bin/beamapp || stop "$version was not installed; the update says why above"

live() {
  local page # captured, not piped into grep -q: with pipefail a match can count as a failure and undo a good deploy
  [[ "$("$BIN" version)" == "$version" ]] &&
    [[ "$(curl -q -fsS --max-time 10 "$SITE/healthz")" == ok ]] &&
    page="$(curl -q -fsS --max-time 10 "$SITE/")" && [[ "$page" == *"$asset"* ]] &&
    curl -q -fsS --max-time 10 -o /dev/null "$SITE$asset"
}
for _ in $(seq 1 12); do
  if live 2>/dev/null; then
    say "$version is live at $SITE"
    exit 0
  fi
  sleep 5
done
# Undo only what this run did. $PREV is what update-binary replaced, so it is the version just before the installed one.
[[ "$("$BIN" version)" == "$version" ]] || stop "$("$BIN" version) is installed now, not $version: another deploy landed. Nothing rolled back"
rc=0; curl -q -sS --max-time 10 -o /dev/null "$SITE/healthz" || rc=$?
case $rc in 6 | 7 | 35) stop "cannot reach $SITE from here: $version stays, healthy on this Mac. Check the site" ;; esac
say "$SITE does not serve $version; putting the previous binary back" >&2
update <"$PREV" || stop "THE ROLLBACK FAILED: docs/ops/runbook.md, Rollback"
stop "rolled back. If the site was already down, see docs/ops/runbook.md, Host down (tunnel)"
