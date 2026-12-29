#!/usr/bin/env bash
# Runs update-binary.sh unprivileged against fake launchctl and curl: a good binary stays, a bad one is rolled back.
set -euo pipefail
command -v shlock >/dev/null || { echo "update-binary: skipped, it only runs on macOS"; exit 0; }
here="$(cd "$(dirname "$0")" && pwd)"
export BEAMAPP_TEST_DIR
BEAMAPP_TEST_DIR="$(mktemp -d)"
trap 'rm -rf "$BEAMAPP_TEST_DIR"' EXIT
cd "$BEAMAPP_TEST_DIR"
mkdir fakes
binary() { printf '#!/bin/sh\n# %s\necho %s\n' "$2" "$1"; } # version, healthy|sick
echo 100 >pid
cat >fakes/launchctl <<'SH'
#!/bin/sh
cd "$BEAMAPP_TEST_DIR"
case "$1" in
  print) printf '\tstate = running\n\tpid = %s\n' "$(cat pid)" ;;
  kickstart) echo $(($(cat pid) + 1)) >pid ;;
esac
SH
printf '#!/bin/sh\ngrep -q healthy "$BEAMAPP_TEST_DIR/beamapp"\n' >fakes/curl
printf '#!/bin/sh\n' >fakes/sleep
chmod +x fakes/*
binary v1 healthy >beamapp
chmod +x beamapp

fail() { echo "FAIL: $1" >&2; exit 1; }
update() { "$here/update-binary.sh" >out 2>&1; }

binary v2 healthy | update || fail "a healthy binary was refused: $(cat out)"
[[ "$(./beamapp)" == v2 && "$(./beamapp.prev)" == v1 ]] || fail "v2 is not live with v1 kept"
if binary v3 sick | update; then fail "an unhealthy binary was accepted"; fi
[[ "$(./beamapp)" == v2 ]] || fail "not rolled back to v2"
if echo junk | update; then fail "junk was accepted"; fi
if : | update; then fail "an empty file was accepted"; fi
[[ "$(./beamapp)" == v2 && "$(cat pid)" == 103 ]] || fail "junk touched the running server"
printf '%s\n' $$ >update.lock
if binary v4 healthy | update; then fail "two updates ran at once"; fi
rm update.lock
[[ -z "$(ls new.* 2>/dev/null)" ]] || fail "temporary files left"
if env -u BEAMAPP_TEST_DIR "$here/update-binary.sh" </dev/null 2>/dev/null; then fail "ran without root"; fi
echo "update-binary: ok"
