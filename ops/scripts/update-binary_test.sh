#!/usr/bin/env bash
# Runs update-binary.sh unprivileged against fake launchctl and curl: a good binary stays, a bad one is rolled back,
# the caller's environment does not reach it, and it refuses paths that someone else could change.
set -euo pipefail
command -v shlock >/dev/null || { echo "update-binary: skipped, it only runs on macOS"; exit 0; }
here="$(cd "$(dirname "$0")" && pwd)"
export BEAMAPP_TEST_DIR
BEAMAPP_TEST_DIR="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$BEAMAPP_TEST_DIR"' EXIT
cd "$BEAMAPP_TEST_DIR"
bin=root/usr/local/bin/beamapp
work=root/usr/local/libexec/beamapp
umask 022
mkdir -p fakes home "$(dirname $bin)" $work root/var/log/beamapp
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
cat >fakes/curl <<'SH'
#!/bin/sh
env >"$BEAMAPP_TEST_DIR/curl-env"
[ "$1" = -q ] || echo "curl reads a curlrc" >"$BEAMAPP_TEST_DIR/curlrc-read"
grep -q healthy "$BEAMAPP_TEST_DIR/root/usr/local/bin/beamapp"
SH
printf '#!/bin/sh\n' >fakes/sleep
chmod +x fakes/*
binary v1 healthy >$bin
chmod 755 $bin

fail() { echo "FAIL: $1" >&2; cat out >&2; exit 1; }
update() { HOME="$PWD/home" CURL_HOME="$PWD/home" BASH_ENV="$PWD/home/env" EVIL=1 "$here/update-binary.sh" "$@" >out 2>&1; }
echo 'touch "$BEAMAPP_TEST_DIR/bash-env-ran"' >home/env

binary v2 healthy | update || fail "a healthy binary was refused"
[[ "$($bin)" == v2 && "$($work/beamapp.prev)" == v1 ]] || fail "v2 is not live with v1 kept"
if binary v3 sick | update; then fail "an unhealthy binary was accepted"; fi
[[ "$($bin)" == v2 ]] || fail "not rolled back to v2"
if echo junk | update; then fail "junk was accepted"; fi
if : | update; then fail "an empty file was accepted"; fi
[[ "$($bin)" == v2 && "$(cat pid)" == 103 ]] || fail "junk touched the running server"
printf '%s\n' $$ >$work/update.lock
if binary v4 healthy | update; then fail "two updates ran at once"; fi
rm $work/update.lock
[[ -z "$(ls $work/new.* 2>/dev/null)" ]] || fail "temporary files left"

# The caller's environment.
[[ ! -e curlrc-read && ! -e bash-env-ran ]] || fail "a file from the caller's HOME was used"
if grep -Eq "^(EVIL|BASH_ENV|CURL_HOME)=|^HOME=$PWD" curl-env; then fail "the caller's environment got through"; fi

# Paths someone else could change. Nothing may be written, and --check must say so too.
refused() {
  if binary v5 healthy | update; then fail "$1: accepted"; fi
  if update --check; then fail "$1: passed --check"; fi
  [[ "$(cat pid)" == 103 ]] || fail "$1: restarted the server"
}
update --check || fail "good paths were refused"
chmod 775 root/usr/local/bin && refused "a group-writable bin folder" && chmod 755 root/usr/local/bin
chmod 777 $work && refused "a world-writable work folder" && chmod 755 $work
echo precious >victim
mv $work/beamapp.prev saved && ln -s "$PWD/victim" $work/beamapp.prev && refused "a symlinked beamapp.prev"
rm $work/beamapp.prev && mv saved $work/beamapp.prev
mv $bin saved && ln -s "$PWD/victim" $bin && refused "a symlinked binary"
rm $bin && mv saved $bin
[[ "$(cat victim)" == precious ]] || fail "wrote through a symlink"
chmod +a "everyone allow add_file" root/usr/local/bin && refused "an ACL that lets anyone add files"
# Long enough that ls may write twice, where a reader that stops at the first match can kill it (a race, so not every run).
many_acls() {
  local u n=0
  for u in $(dscl . -list /Users); do
    ! chmod +a "$u allow add_file" "$1" 2>/dev/null || n=$((n + 1))
    [[ $n -lt 100 ]] || return 0
  done
  fail "only $n ACL entries added"
}
many_acls root/usr/local/bin && refused "a folder with many ACL entries"
chmod -N root/usr/local/bin
mv root/var/log/beamapp logs && ln -s "$PWD/logs" root/var/log/beamapp && refused "a symlinked log folder"
rm root/var/log/beamapp && mv logs root/var/log/beamapp

# The test folder only counts when not root: the root branch is taken first and drops it.
[[ "$(grep -n 'EUID -eq 0' "$here/update-binary.sh" | head -1 | cut -d: -f1)" -lt \
  "$(grep -n 'BEAMAPP_TEST_DIR:-' "$here/update-binary.sh" | head -1 | cut -d: -f1)" ]] || fail "test branch before root"
if env -u BEAMAPP_TEST_DIR "$here/update-binary.sh" </dev/null 2>/dev/null; then fail "ran without root"; fi
# install.sh stops at a link in a folder _beamapp used to own.
eval "$(sed -n '/^plain_files()/,/^}/p' "$here/install.sh")"
mkdir etc && echo secret >etc/config.json
plain_files etc || fail "a plain config was refused"
ln victim etc/hard
if plain_files etc 2>/dev/null; then fail "a hard link was accepted"; fi
chmod +a "everyone allow add_file" etc && rm etc/hard
if plain_files etc 2>/dev/null; then fail "an ACL on the folder was accepted"; fi
many_acls etc && if plain_files etc 2>/dev/null; then fail "many ACL entries were accepted"; fi
chmod -N etc && plain_files etc || fail "a folder without the ACL was refused"
ln -s "$PWD/victim" etc/soft && if plain_files etc 2>/dev/null; then fail "a symlink was accepted"; fi
if grep -Eq 'run (chown|chmod)' "$here/install.sh"; then fail "install.sh changes files by path as root"; fi
echo "update-binary: ok"
