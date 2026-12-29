#!/usr/bin/env bash
# Install or upgrade BeamApp on this Mac. Idempotent: safe to re-run; every step checks before acting.
#
#   sudo ops/scripts/install.sh [--binary ./bin/beamapp] [--allow-deploy] [--dry-run]
#
# Does: _beamapp user and group, directories with strict modes, binary (keeps the old one for rollback),
# example config if none exists, LaunchDaemons (server, cloudflared, heartbeat), newsyslog rotation.
# --allow-deploy: lets the user running sudo swap the server binary later without a password (`make deploy`).
# Does NOT: create the Cloudflare tunnel or write secrets. See docs/ops/hosting.md.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
BINARY="$REPO/bin/beamapp"
DRY=0
ALLOW_DEPLOY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --binary) BINARY="$2"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    --allow-deploy) ALLOW_DEPLOY=1; shift ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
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
  # Captured first: with pipefail, `cmd | grep -q` can fail on a match, and a taken id would then look free.
  used="$(dscl . -list /Users UniqueID | awk '{print $2}'; dscl . -list /Groups PrimaryGroupID | awk '{print $2}')"
  for id in $(seq 400 499); do
    if ! grep -qx -- "$id" <<<"$used"; then uid=$id; break; fi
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
# root owns both folders and _beamapp only the files in them, so it cannot swap a file for a link that root would
# then follow (here, or newsyslog in $LOGDIR). A link left from when _beamapp owned the folder stops the install.
plain_files() {
  local acl odd
  # The ACL first, so nobody it lets in can change the folder after the scan. Captured, not piped into grep -q:
  # with pipefail that can fail on a match, and an ACL would then read as none.
  acl="$(/bin/ls -lde "$1")" || return 1
  if [[ "$acl" == *' allow '* ]]; then
    echo "    $1 has an ACL that lets others change it: look at it (ls -lde) and remove it (chmod -N)" >&2
    return 1
  fi
  odd="$(find "$1" -mindepth 1 \( ! -type f -o -links +1 \))" || return 1
  [[ -z "$odd" ]] || { echo "    not a plain file, look at it and remove it first: $odd" >&2; return 1; }
}
run install -d -o root -g "$USER_NAME" -m 0750 "$ETC"
run plain_files "$ETC"
run install -d -o root -g "$USER_NAME" -m 0750 "$LOGDIR"
run plain_files "$LOGDIR"
for f in server cloudflared heartbeat; do
  log="$LOGDIR/$f.log"
  if [[ ! -e "$log" ]]; then run install -o "$USER_NAME" -g "$USER_NAME" -m 0640 /dev/null "$log"; fi
done

step "Binary (previous kept as beamapp.prev)"
# install -S writes a new file and renames it, so a symlink at the target is replaced, never followed.
if [[ -f "$BIN" ]]; then run install -S -o root -g wheel -m 0755 "$BIN" "$LIBEXEC/beamapp.prev"; fi
if [[ -e "$BIN.prev" || -L "$BIN.prev" ]]; then run rm -f "$BIN.prev"; fi # where it was kept before 2026-12-29
run install -S -o root -g wheel -m 0755 "$BINARY" "$BIN"
run install -o root -g wheel -m 0755 "$REPO/ops/scripts/healthcheck.sh" "$LIBEXEC/healthcheck.sh"
run install -o root -g wheel -m 0755 "$REPO/ops/scripts/update-binary.sh" "$LIBEXEC/update-binary"

if [[ $ALLOW_DEPLOY -eq 1 ]]; then
  step "Password-free binary updates for ${SUDO_USER:-the sudo user}"
  # The rule is only as strong as the paths: whoever can replace the script or a folder above it gets root.
  # update-binary checks them again on every run.
  if [[ $DRY -eq 0 ]]; then
    /bin/bash -p "$REPO/ops/scripts/update-binary.sh" --check || { echo "    no rule added" >&2; exit 1; }
  fi
  if [[ $DRY -eq 0 ]]; then
    [[ "${SUDO_USER:-root}" != root ]] || { echo "    run this through sudo from your own account" >&2; exit 1; }
    rule="$(mktemp "$LIBEXEC/rule.XXXXXX")" # not $TMPDIR: the caller could swap a file there
    # The trailing "" means: this command with no arguments, nothing else.
    printf '%s ALL=(root) NOPASSWD: %s ""\n' "$SUDO_USER" "$LIBEXEC/update-binary" >"$rule"
    visudo -cf "$rule"
    run install -o root -g wheel -m 0440 "$rule" /etc/sudoers.d/beamapp-deploy
    rm -f "$rule"
  else
    echo "    (dry run) /etc/sudoers.d/beamapp-deploy: <you> ALL=(root) NOPASSWD: $LIBEXEC/update-binary \"\""
  fi
fi

step "Config (only if missing; never overwritten)"
if [[ -f "$ETC/config.json" ]]; then
  echo "    $ETC/config.json exists, left unchanged"
else
  run install -o "$USER_NAME" -g "$USER_NAME" -m 0600 "$REPO/ops/config/config.example.json" "$ETC/config.json"
fi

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
  job="$(launchctl print system/com.beamapp.server 2>/dev/null)" || job=""
  if [[ $ok -eq 0 && "$job" == *"spawn failed"* ]]; then
    echo "    launchd reports spawn failed: reloading com.beamapp.server"
    run launchctl bootout system/com.beamapp.server || true
    run launchctl bootstrap system /Library/LaunchDaemons/com.beamapp.server.plist
    for _ in $(seq 1 15); do
      if curl -fsS --max-time 5 http://127.0.0.1:8791/healthz >/dev/null 2>&1; then ok=1; break; fi
      sleep 2
    done
  fi
  if [[ $ok -eq 0 ]]; then
    echo "    healthz FAILED: see $LOGDIR/server.log and docs/ops/runbook.md (server down, rollback)" >&2
    exit 1
  fi
  echo "    healthz ok"
else
  echo "    (dry run) curl -fsS http://127.0.0.1:8791/healthz"
fi
