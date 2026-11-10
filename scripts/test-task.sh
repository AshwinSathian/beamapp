#!/usr/bin/env bash
# Runs exactly the tests a plan task names. Mapping: docs/plan/tasks.json ("tests": {"go": [...], "web": [...]}).
set -euo pipefail
id="$1"
root="$(cd "$(dirname "$0")/.." && pwd)"
json="$root/docs/plan/tasks.json"
read -r go_pkgs web_files < <(python3 - "$json" "$id" <<'PY'
import json, sys
tasks = {t["id"]: t for t in json.load(open(sys.argv[1]))["tasks"]}
t = tasks.get(sys.argv[2])
if not t:
    sys.exit(f"unknown task {sys.argv[2]}")
tests = t.get("tests", {})
print(",".join(tests.get("go", [])) or "-", ",".join(tests.get("web", [])) or "-")
PY
)
status=0
if [[ "$go_pkgs" != "-" ]]; then
  IFS=, read -ra pkgs <<<"$go_pkgs"
  (cd "$root" && go test -race -count=1 "${pkgs[@]}") || status=1
fi
if [[ "$web_files" != "-" ]]; then
  IFS=, read -ra files <<<"$web_files"
  (cd "$root/web" && npx vitest run "${files[@]}") || status=1
fi
exit $status
