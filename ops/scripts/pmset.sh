#!/usr/bin/env bash
# Keep the Mac awake and self-restarting while on power (docs/ops/hosting.md step 1).
#   sudo ops/scripts/pmset.sh [--dry-run]
set -euo pipefail
DRY=0; [[ "${1:-}" == "--dry-run" ]] && DRY=1
cmd=(pmset -c sleep 0 disksleep 0 standby 0 powernap 0 autorestart 1 womp 1)
echo "Current AC settings:"; pmset -g custom 2>/dev/null | sed -n '/AC Power/,$p' | sed 's/^/  /' || true
echo "\$ ${cmd[*]}"
if [[ $DRY -eq 0 ]]; then
  [[ $EUID -eq 0 ]] || { echo "run with sudo" >&2; exit 1; }
  "${cmd[@]}"
  echo "Done. Also: System Settings > General > Software Update > Automatic updates: turn off 'Install macOS updates'."
fi
