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
[ "$1" != build ] || { mkdir -p bin; printf '#!/bin/sh\necho %s\n' "$(cat name)" >bin/beamapp; chmod +x bin/beamapp; }
SH
# sudo -n -l UPDATE asks; sudo -n UPDATE runs it: keep the installed binary as prev, install stdin.
cat >"$T/fakes/sudo" <<'SH'
#!/bin/sh
[ "$2" != -l ] || exit 0
echo update >>"$T/log"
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
[[ "$(git worktree list | wc -l)" -eq 1 && "$(cat name)" == uncommitted ]] || fail "a worktree was left or the checkout changed"
echo "deploy: ok"
