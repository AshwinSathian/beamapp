#!/bin/bash -p
# Replace the BeamApp server binary with the one on stdin, restart, and go back to the old one if it is not healthy.
#
# install.sh puts a root-owned copy at /usr/local/libexec/beamapp/update-binary; `make deploy` runs that copy.
# With --allow-deploy it may run as root without a password, so it takes no arguments, reads no caller path (the
# binary arrives on stdin, so root never opens a file the caller names), trusts no PATH, and changes nothing but
# the server binary, which launchd runs as the unprivileged _beamapp user.
set -euo pipefail
PATH=/usr/bin:/bin:/usr/sbin:/sbin
umask 022

BIN=/usr/local/bin/beamapp
WORK=/usr/local/libexec/beamapp
AS_SERVICE=(sudo -u _beamapp)
TRIES=75
if [[ $EUID -ne 0 ]]; then
  # update-binary_test.sh runs this unprivileged against a folder of fakes. Root never reaches this branch.
  [[ -n "${BEAMAPP_TEST_DIR:-}" ]] || { echo "run with sudo" >&2; exit 1; }
  BIN="$BEAMAPP_TEST_DIR/beamapp" WORK="$BEAMAPP_TEST_DIR" AS_SERVICE=(env) TRIES=3
  PATH="$BEAMAPP_TEST_DIR/fakes:$PATH"
fi
JOB=system/com.beamapp.server

# Two restarts inside one 120 s drain took the site down on 2026-12-19: one update at a time.
shlock -f "$WORK/update.lock" -p $$ || { echo "another update is running" >&2; exit 1; }
new="$(mktemp "$WORK/new.XXXXXX")"
trap 'rm -f "$new" "$WORK/update.lock"' EXIT

head -c 100000000 >"$new"
chmod 0755 "$new"
version="$("${AS_SERVICE[@]}" "$new" version </dev/null)" && [[ -n "$version" ]] || { echo "stdin is not a working beamapp binary" >&2; exit 1; }

pid() { launchctl print "$JOB" 2>/dev/null | awk '$1 == "pid" && $2 == "=" { print $3; exit }'; }

# Restart and wait for a new process to answer: the old one keeps the port, and may still answer, while it drains.
restart() {
  local old now i
  old="$(pid)"
  launchctl kickstart -k "$JOB" || true
  for ((i = 0; i < TRIES; i++)); do
    now="$(pid)"
    if [[ -n "$now" && "$now" != "$old" ]] && curl -fsS --max-time 5 http://127.0.0.1:8791/healthz >/dev/null 2>&1; then
      return 0
    fi
    if launchctl print "$JOB" 2>/dev/null | grep -q "spawn failed"; then
      launchctl bootout "$JOB" || true
      launchctl bootstrap system /Library/LaunchDaemons/com.beamapp.server.plist || true
    fi
    sleep 2
  done
  return 1
}

trap '' INT TERM HUP # from here on it finishes or rolls back
cp -p "$BIN" "$BIN.prev"
mv -f "$new" "$BIN"
if restart; then
  echo "running $version"
  exit 0
fi
echo "$version is not healthy: going back to the previous binary" >&2
cp -p "$BIN.prev" "$new"
mv -f "$new" "$BIN"
restart && echo "rolled back; the previous version is serving" >&2 ||
  echo "THE PREVIOUS VERSION IS NOT HEALTHY EITHER: docs/ops/runbook.md, Host down" >&2
exit 1
