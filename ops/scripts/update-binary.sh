#!/bin/bash -p
# Replace the BeamApp server binary with the one on stdin, restart, and go back to the old one if it is not healthy.
#
# install.sh puts a root-owned copy at /usr/local/libexec/beamapp/update-binary; `make deploy` runs that copy.
# With --allow-deploy it may run as root without a password, so it takes no input but the binary on stdin (root
# never opens a file the caller names), drops the caller's environment, uses only root-owned paths, and changes
# nothing but the server binary, which launchd runs as the unprivileged _beamapp user.
#
#   update-binary --check   only checks the paths (install.sh, before it adds the sudo rule)

# First of all, before any other program runs: a clean environment. macOS sudo keeps the caller's HOME, and curl
# would read ~/.curlrc from it. The sudo rule allows no arguments, so the caller cannot pass --clean.
SELF=/usr/local/libexec/beamapp/update-binary
if [[ "${1:-}" != --clean ]]; then
  if [[ $EUID -eq 0 ]]; then
    [[ "${1:-}" != --check ]] || SELF="$0" # install.sh runs it from the repo, with a password
    exec /usr/bin/env -i HOME=/var/root PATH=/usr/bin:/bin:/usr/sbin:/sbin /bin/bash -p "$SELF" --clean "$@"
  fi
  # update-binary_test.sh runs this unprivileged against a folder of fakes. Root never reaches this line.
  [[ -n "${BEAMAPP_TEST_DIR:-}" ]] || { echo "run with sudo" >&2; exit 1; }
  exec /usr/bin/env -i HOME=/var/empty PATH="$BEAMAPP_TEST_DIR/fakes:/usr/bin:/bin" \
    BEAMAPP_TEST_DIR="$BEAMAPP_TEST_DIR" /bin/bash -p "$0" --clean "$@"
fi
shift
set -euo pipefail
umask 022

OWNER=0
AS_SERVICE=(/usr/bin/sudo -u _beamapp)
TRIES=75
ROOT=""
if [[ $EUID -ne 0 ]]; then
  ROOT="$BEAMAPP_TEST_DIR/root" OWNER=$EUID AS_SERVICE=(/usr/bin/env) TRIES=3
fi
BIN="$ROOT/usr/local/bin/beamapp"
WORK="$ROOT/usr/local/libexec/beamapp"
LOGS="$ROOT/var/log/beamapp"
JOB=system/com.beamapp.server

# Root writes to these, so nobody else may be able to replace them: right owner, no symlink, no group or other
# write, no ACL that allows anything. LOGS is here because newsyslog rotates the files in it as root.
check_paths() {
  local p acl bad=0
  for p in "$ROOT/" "$ROOT/usr" "$ROOT/usr/local" "$ROOT/usr/local/bin" "$ROOT/usr/local/libexec" \
    "$WORK" "$WORK/update-binary" "$LOGS" "$BIN" "$WORK/beamapp.prev"; do
    if [[ ! -e "$p" && ! -L "$p" ]]; then continue; fi
    # Captured, not piped into grep -q: with pipefail that can fail on a match, and an ACL would read as none.
    acl="$(/bin/ls -lde "$p")" || acl=" allow "
    if [[ -L "${p%/}" || "$(stat -f %u "$p")" != "$OWNER" || -n "$(find "$p" -maxdepth 0 -perm +022)" ||
      "$acl" == *' allow '* ]]; then
      echo "$p is a symlink or can be changed by someone other than root: sudo chown root and chmod go-w it" >&2
      bad=1
    fi
  done
  return $bad
}
check_paths || exit 1
[[ "${1:-}" != --check ]] || exit 0
[[ -d "$WORK" && -f "$BIN" ]] || { echo "not installed: run ops/scripts/install.sh first" >&2; exit 1; }

# Two restarts inside one 120 s drain took the site down on 2026-12-19: one update at a time.
shlock -f "$WORK/update.lock" -p $$ || { echo "another update is running" >&2; exit 1; }
new="$(mktemp "$WORK/new.XXXXXX")"
trap 'rm -f "$new" "$WORK/update.lock"' EXIT

head -c 100000000 >"$new"
chmod 0755 "$new"
version="$("${AS_SERVICE[@]}" "$new" version </dev/null)" && [[ -n "$version" ]] || {
  echo "stdin is not a working beamapp binary" >&2
  exit 1
}

pid() { launchctl print "$JOB" 2>/dev/null | awk '$1 == "pid" && $2 == "=" { print $3; exit }'; }

# Restart and wait for a new process to answer: the old one keeps the port, and may still answer, while it drains.
restart() {
  local old now i
  old="$(pid)"
  launchctl kickstart -k "$JOB" || true
  for ((i = 0; i < TRIES; i++)); do
    now="$(pid)"
    if [[ -n "$now" && "$now" != "$old" ]] &&
      curl -q -fsS --max-time 5 http://127.0.0.1:8791/healthz >/dev/null 2>&1; then # -q, first: no curlrc
      return 0
    fi
    if launchctl print "$JOB" 2>/dev/null | grep "spawn failed" >/dev/null; then
      launchctl bootout "$JOB" || true
      launchctl bootstrap system /Library/LaunchDaemons/com.beamapp.server.plist || true
    fi
    sleep 2
  done
  return 1
}

# Every write is a new file in the root-owned folder, then a rename, which replaces a symlink and never follows it.
trap '' INT TERM HUP # from here on it finishes or rolls back
prev="$(mktemp "$WORK/new.XXXXXX")"
cat "$BIN" >"$prev"
chmod 0755 "$prev"
mv -f "$prev" "$WORK/beamapp.prev"
mv -f "$new" "$BIN"
if restart; then
  echo "running $version"
  exit 0
fi
echo "$version is not healthy: going back to the previous binary" >&2
new="$(mktemp "$WORK/new.XXXXXX")"
cat "$WORK/beamapp.prev" >"$new"
chmod 0755 "$new"
mv -f "$new" "$BIN"
restart && echo "rolled back; the previous version is serving" >&2 ||
  echo "THE PREVIOUS VERSION IS NOT HEALTHY EITHER: docs/ops/runbook.md, Host down" >&2
exit 1
