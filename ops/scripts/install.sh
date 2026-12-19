#!/usr/bin/env bash
# Install or upgrade BeamApp on this Mac. Idempotent: safe to re-run; every step checks before acting.
#
#   sudo ops/scripts/install.sh [--binary ./bin/beamapp] [--dry-run]
#
# Does: _beamapp user and group, directories with strict modes, binary (keeps beamapp.prev for rollback),
# example config if none exists, LaunchDaemons (server, cloudflared, heartbeat), newsyslog rotation.
# Does NOT: create the Cloudflare tunnel, set the passphrase, write secrets. See docs/ops/hosting.md.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
BINARY="$REPO/bin/beamapp"
DRY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --binary) BINARY="$2"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

USER_NAME=_beamapp
ETC=/usr/local/etc/beamapp
LIBEXEC=/usr/local/libexec/beamapp
LOGDIR=/var/log/beamapp
BIN=/usr/local/bin/beamapp
DAEMONS=(com.beamapp.server com.beamapp.cloudflared com.beamapp.heartbeat)

step() { printf '\n==> %s\n' "$*"; }
run() {
  printf '    $ %s\n' "$*"
  if [[ $DRY -eq 0 ]]; then "$@"; fi
}

if [[ $DRY -eq 0 && $EUID -ne 0 ]]; then
  echo "run with sudo (or --dry-run to preview)" >&2
  exit 1
fi
[[ -f "$BINARY" ]] || { echo "binary not found: $BINARY (run: make build)" >&2; [[ $DRY -eq 1 ]] || exit 1; }

step "Preflight: port 8791 must be free or already ours"
if lsof -nP -iTCP:8791 -sTCP:LISTEN 2>/dev/null | awk 'NR>1 {print $1}' | grep -vq '^beamapp$'; then
  echo "    WARNING: 127.0.0.1:8791 is held by another process:"
  lsof -nP -iTCP:8791 -sTCP:LISTEN | sed 's/^/      /'
  echo "    Change \"listen\" in $ETC/config.json and the ingress in $ETC/cloudflared.yml before starting."
fi

step "User and group $USER_NAME"
if dscl . -read "/Users/$USER_NAME" >/dev/null 2>&1; then
  echo "    exists"
else
  uid=""
  for id in $(seq 400 499); do
    if ! dscl . -list /Users UniqueID | awk '{print $2}' | grep -qx "$id" &&
       ! dscl . -list /Groups PrimaryGroupID | awk '{print $2}' | grep -qx "$id"; then uid=$id; break; fi
  done
  [[ -n "$uid" ]] || { echo "no free id in 400-499" >&2; exit 1; }
  run dscl . -create "/Groups/$USER_NAME"
  run dscl . -create "/Groups/$USER_NAME" PrimaryGroupID "$uid"
  run dscl . -create "/Groups/$USER_NAME" RealName "BeamApp"
  run dscl . -create "/Users/$USER_NAME"
  run dscl . -create "/Users/$USER_NAME" UniqueID "$uid"
  run dscl . -create "/Users/$USER_NAME" PrimaryGroupID "$uid"
  run dscl . -create "/Users/$USER_NAME" UserShell /usr/bin/false
  run dscl . -create "/Users/$USER_NAME" NFSHomeDirectory /var/empty
  run dscl . -create "/Users/$USER_NAME" RealName "BeamApp"
  run dscl . -create "/Users/$USER_NAME" IsHidden 1
fi

step "Directories"
run install -d -o root -g wheel -m 0755 "$LIBEXEC"
run install -d -o "$USER_NAME" -g "$USER_NAME" -m 0700 "$ETC"
run install -d -o "$USER_NAME" -g "$USER_NAME" -m 0750 "$LOGDIR"

step "Binary (previous kept as beamapp.prev)"
if [[ -f "$BIN" ]]; then run cp -p "$BIN" "$BIN.prev"; fi
run install -o root -g wheel -m 0755 "$BINARY" "$BIN"
run install -o root -g wheel -m 0755 "$REPO/ops/scripts/healthcheck.sh" "$LIBEXEC/healthcheck.sh"

step "Config (only if missing; never overwritten)"
if [[ -f "$ETC/config.json" ]]; then
  echo "    $ETC/config.json exists, left unchanged"
else
  run install -o "$USER_NAME" -g "$USER_NAME" -m 0600 "$REPO/ops/config/config.example.json" "$ETC/config.json"
  echo "    next: sudo $BIN passwd -config $ETC/config.json   (keeps the file owned by $USER_NAME)"
fi
for f in "$ETC"/*; do
  [[ -e "$f" ]] || continue
  run chown "$USER_NAME:$USER_NAME" "$f"
  run chmod 0600 "$f"
done

step "Log rotation"
run install -o root -g wheel -m 0644 "$REPO/ops/newsyslog/beamapp.conf" /etc/newsyslog.d/beamapp.conf

step "LaunchDaemons"
for label in "${DAEMONS[@]}"; do
  src="$REPO/ops/launchd/$label.plist"
  dst="/Library/LaunchDaemons/$label.plist"
  if [[ $label == com.beamapp.cloudflared && ! -f "$ETC/cloudflared.yml" ]]; then
    echo "    skip $label: $ETC/cloudflared.yml missing (docs/ops/hosting.md step 3)"
    continue
  fi
  run install -o root -g wheel -m 0644 "$src" "$dst"
  if launchctl print "system/$label" >/dev/null 2>&1; then
    run launchctl kickstart -k "system/$label"
  else
    run launchctl bootstrap system "$dst"
  fi
done

step "Smoke test"
if [[ $DRY -eq 0 ]]; then
  # kickstart -k lets the old server drain for up to drainMs (120 s) before the new one binds the port.
  ok=0
  for _ in $(seq 1 70); do
    if curl -fsS --max-time 5 http://127.0.0.1:8791/healthz >/dev/null 2>&1; then ok=1; break; fi
    sleep 2
  done
  # Two kickstarts during one drain (install.sh run twice within 2 min) can leave launchd at "spawn failed"
  # (exit 78, EX_CONFIG) with nothing in server.log; a fresh bootout + bootstrap clears it (2026-12-19 outage).
  if [[ $ok -eq 0 ]] && launchctl print system/com.beamapp.server 2>/dev/null | grep -q "spawn failed"; then
    echo "    launchd reports spawn failed: reloading com.beamapp.server"
    run launchctl bootout system/com.beamapp.server || true
    run launchctl bootstrap system /Library/LaunchDaemons/com.beamapp.server.plist
    for _ in $(seq 1 15); do
      if curl -fsS --max-time 5 http://127.0.0.1:8791/healthz >/dev/null 2>&1; then ok=1; break; fi
      sleep 2
    done
  fi
  [[ $ok -eq 1 ]] && echo "    healthz ok" || echo "    healthz FAILED: see $LOGDIR/server.log and docs/ops/runbook.md (server down)"
else
  echo "    (dry run) curl -fsS http://127.0.0.1:8791/healthz"
fi
