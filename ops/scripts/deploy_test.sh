#!/usr/bin/env bash
# deploy.sh against fakes: that it ships origin/main, when it puts the previous binary back and when it must not.
# No root, no network.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
unset $(git rev-parse --local-env-vars) # a hook exports GIT_DIR; the commit below would land in the real repository
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
export T PATH="$T/fakes:$PATH"
mkdir -p "$T/fakes" "$T/repo/ops/scripts" "$T/repo/server/internal/web/dist"
cd "$T/repo"
sed -e "s#^UPDATE=.*#UPDATE=$T/update#" -e "s#^BIN=.*#BIN=$T/installed#" -e "s#^PREV=.*#PREV=$T/prev#" \
  "$here/deploy.sh" >ops/scripts/deploy.sh
echo '<script src="/assets/app-new.js">' >server/internal/web/dist/index.html
echo bin/ >.gitignore
binary() { printf '#!/bin/sh\necho %s\n' "$1"; }
# The binary's version is what the `name` file of the tree it was built in says.
cat >"$T/fakes/make" <<'SH'
#!/bin/sh
echo "$*" >>"$T/made"
[ "$1" != ci ] || at ci || exit 143
[ "$1" != build ] || { mkdir -p bin; printf '#!/bin/sh\necho %s\n' "$(cat name)" >bin/beamapp; chmod +x bin/beamapp; }
SH
# sudo -n -l UPDATE asks; sudo -n UPDATE runs it: keep the installed binary as prev, install stdin.
cat >"$T/fakes/sudo" <<'SH'
#!/bin/sh
[ "$2" != -l ] || exit 0
echo update >>"$T/log"
echo "updating" || exit 141
[ "$(wc -l <"$T/log")" -gt 1 ] || at update || exit 143
cat >"$T/stdin"; cp "$T/installed" "$T/prev"; cp "$T/stdin" "$T/installed"; chmod +x "$T/installed"
if [ -f "$T/race" ]; then rm "$T/race"; printf '#!/bin/sh\necho theirs\n' >"$T/installed"; fi
SH
# `offline` is the state from which nothing answers: before (always) or after (once something was installed).
cat >"$T/fakes/curl" <<'SH'
#!/bin/sh
case "$(cat "$T/offline" 2>/dev/null)" in before) exit 6 ;; after) [ ! -f "$T/log" ] || exit 6 ;; esac
case "$*" in *healthz) echo ok ;; *) cat "$T/page" ;; esac
SH
printf '#!/bin/sh\n' >"$T/fakes/sleep"
# `signal` names the step at which `deploy` is told to stop. The step then takes a second and dies if a signal ends it.
cat >"$T/fakes/at" <<'SH'
#!/bin/sh
[ "$(cat "$T/signal" 2>/dev/null)" = "$1" ] || exit 0
touch "$T/reached"
/bin/sleep 1
SH
chmod +x "$T"/fakes/*
commit() { git add -A && git -c user.name=t -c user.email=t@t -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -qm x; }
echo new >name
git init -q -b main && commit
git clone -q --bare . "$T/origin.git" && git remote add origin "$T/origin.git"
# What is checked out from here on: a branch that is not on main, with uncommitted changes.
git switch -q -c feature && echo feature >name && commit
echo uncommitted >name

deploy() {
  rm -f "$T/log"
  binary old >"$T/installed" && chmod +x "$T/installed"
  bash ops/scripts/deploy.sh >"$T/out" 2>&1
}
installed() { sh "$T/installed"; }
fail() { echo "deploy_test: FAIL: $1" >&2; cat "$T/out" >&2; exit 1; }

# Longer than a pipe holds, with the match first: a reader that stops there must not turn it into a miss.
{ echo '/assets/app-new.js'; head -c 300000 /dev/zero | tr '\0' x; } >"$T/page"
deploy || fail "a good deploy failed"
[[ "$(installed)" == new ]] || fail "installed $(installed), not origin/main"
grep -q 'setup$' "$T/made" || fail "the worktree was not set up"

echo /assets/app-old.js >"$T/page"
if deploy; then fail "a site that serves another build passed"; fi
[[ "$(installed)" == old ]] || fail "not rolled back"

touch "$T/race"
if deploy; then fail "another deploy's binary was reported as ours"; fi
[[ "$(installed)" == theirs ]] || fail "another deploy's binary was replaced"

echo after >"$T/offline"
if deploy; then fail "an unreachable site passed"; fi
[[ "$(installed)" == new ]] || fail "a network fault here undid a deploy"
echo before >"$T/offline"
if deploy; then fail "deployed without a network to check it"; fi
[[ ! -f "$T/log" ]] || fail "installed without a network"
rm "$T/offline"

# Real signals to the whole process group, as a command timeout sends them, or to the script alone.
interrupt() { # step, "group" or "alone", "read" or "gone": whether anybody still reads the output
  rm -f "$T/log" "$T/reached"; echo "$1" >"$T/signal"
  binary old >"$T/installed" && chmod +x "$T/installed"
  # A process group of its own, and INT not ignored, as bash does for a job in the background.
  perl -MPOSIX -e 'POSIX::setsid(); $SIG{INT} = "DEFAULT"; open STDOUT, ">", "$ENV{T}/out"; open STDERR, ">&", STDOUT;
    if ($ARGV[0] eq "gone") { pipe R, P; open STDOUT, ">&", P; open STDERR, ">&", P; if (!fork) { close P; close STDOUT; close STDERR; 1 until -f "$ENV{T}/reached"; exit } close R; close P }
    exec "bash", "ops/scripts/deploy.sh"' "$3" &
  local pid=$! rc=0 s
  for _ in {1..20}; do [[ ! -f "$T/reached" ]] || break; /bin/sleep 0.5; done
  for s in TERM INT HUP; do if [[ "$2" == group ]]; then kill -$s -- "-$pid"; else kill -$s "$pid"; fi 2>/dev/null || true; done
  wait "$pid" || rc=$?
  rm "$T/signal"
  [[ -f "$T/reached" ]] || fail "$1 was never reached"
  /bin/sleep 1.2 # anything left running would have written by now
  [[ "$(git worktree list | wc -l)" -eq 1 ]] || fail "a signal during $1 left the worktree"
  return $rc
}
for who in group alone; do
  if interrupt ci "$who" read; then fail "a deploy stopped during the checks passed"; fi
  [[ ! -f "$T/log" && "$(installed)" == old ]] || fail "a signal during the checks did not stop the deploy ($who)"
done
echo /assets/app-old.js >"$T/page"
for how in "group read" "alone read" "group gone"; do
  if interrupt update $how; then fail "a site that serves another build passed"; fi
  [[ "$(installed)" == old && "$(wc -l <"$T/log")" -eq 2 ]] || fail "a signal ($how) stopped the rollback"
done
echo /assets/app-new.js >"$T/page"
interrupt update group read || fail "a signal undid a good deploy"
[[ "$(installed)" == new ]] || fail "a signal stopped a good deploy"

[[ "$(git worktree list | wc -l)" -eq 1 && "$(cat name)" == uncommitted ]] || fail "a worktree was left or the checkout changed"
echo "deploy: ok"
