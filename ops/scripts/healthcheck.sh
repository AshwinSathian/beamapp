#!/usr/bin/env bash
# Run every 60 s by com.beamapp.heartbeat. Pings the external heartbeat URL on success, <url>/fail otherwise.
# The URL lives in /usr/local/etc/beamapp/heartbeat.url (0600). Without it, results only go to the log.
set -uo pipefail
URL_FILE=${BEAMAPP_HEARTBEAT_FILE:-/usr/local/etc/beamapp/heartbeat.url}
LOCAL=${BEAMAPP_LOCAL:-http://127.0.0.1:8791/healthz}
PUBLIC=${BEAMAPP_PUBLIC:-https://beam.ashwinsathian.com/healthz}

status=ok
curl -fsS --max-time 5 "$LOCAL" >/dev/null 2>&1 || status="local_down"
if [[ $status == ok ]]; then
  curl -fsS --max-time 10 "$PUBLIC" >/dev/null 2>&1 || status="tunnel_down"
fi
printf '%s heartbeat %s\n' "$(date -u +%FT%TZ)" "$status"

[[ -r "$URL_FILE" ]] || exit 0
url=$(tr -d '[:space:]' < "$URL_FILE")
[[ -n "$url" ]] || exit 0
if [[ $status == ok ]]; then
  curl -fsS --max-time 10 --retry 2 "$url" >/dev/null 2>&1
else
  curl -fsS --max-time 10 --retry 2 --data-raw "$status" "$url/fail" >/dev/null 2>&1
fi
exit 0
