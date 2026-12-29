# Runbook

Short procedures for the owner. Paths and labels match `docs/ops/hosting.md`.

## Reading logs

```bash
tail -f /var/log/beamapp/server.log          # JSON lines: event, slot (4-char prefix), reason, status, dur_ms
tail -f /var/log/beamapp/cloudflared.log
tail -n 20 /var/log/beamapp/heartbeat.log
curl -s http://127.0.0.1:9091/debug/vars | python3 -m json.tool
```

Note: `turn.revoked` in `/debug/vars` counts FAILED TURN credential revokes (Q43), not successful ones.

Logs never contain IPs, tokens, file names or signalling payloads. If you see one,
that is a bug: rotate the log (`sudo newsyslog -F /var/log/beamapp/server.log`) and file it.

## Host down (heartbeat alert)

1. `local_down` or no heartbeat at all:
   - `sudo launchctl print system/com.beamapp.server | grep -E 'state|last exit'`
   - `tail -n 50 /var/log/beamapp/server.log`
   - Config error: fix `/usr/local/etc/beamapp/config.json` (modes must be 0600, owner `_beamapp`), then
     `sudo launchctl kickstart -k system/com.beamapp.server`.
   - Port taken: `lsof -nP -iTCP:8791 -sTCP:LISTEN`.
   - `job state = spawn failed`, `last exit code = 78: EX_CONFIG` and nothing new in `server.log`: launchd
     never started the binary (seen 2026-12-19 after two `install.sh` runs within one 120 s drain). Reload the
     job: `sudo launchctl bootout system/com.beamapp.server`, then
     `sudo launchctl bootstrap system /Library/LaunchDaemons/com.beamapp.server.plist`. `install.sh` now does
     this itself when its smoke test finds that state. Do not run `install.sh` again until the previous run
     printed `healthz ok`.
2. `tunnel_down`: `sudo launchctl print system/com.beamapp.cloudflared`, `tail -n 50
   /var/log/beamapp/cloudflared.log`, `cloudflared tunnel info beamapp`.
3. Nothing answers at all after a power cut: FileVault is waiting at the unlock screen. Unlock it at the Mac.
   Next planned reboot: `sudo fdesetup authrestart`.

## Deploy

`make deploy`, from any checkout. It takes `origin/main` into a temporary worktree and installs what the checks need
(`make setup`), runs `make ci` and `make build` there, swaps the binary, waits for the new process to answer healthz,
and checks that `https://beam.ashwinsathian.com` serves this build. If either check fails it puts the previous binary
back and exits 1. The server drains for up to 120 s: peer-to-peer transfers already running are unaffected; signalling
clients reconnect with their resume token.

Run it in the background: `make ci` can outlast a ten-minute command limit. INT, TERM or HUP before the swap stops it
with nothing installed. From the swap on it ignores them and keeps checking until the new version is live or rolled
back; only `kill -9` ends it early.

Once per Mac, and again after a change to `ops/scripts/update-binary.sh`:
`make build && sudo ops/scripts/install.sh --allow-deploy`. That installs a root-owned copy of the script and one
sudo rule for it, so `make deploy` needs no password. The rule allows that command with no arguments and nothing
else, and the script drops the caller's environment and refuses to run when a path it writes can be changed by
anyone but root. To withdraw it: `sudo rm /etc/sudoers.d/beamapp-deploy`.

A change to `ops/launchd/`, `ops/newsyslog/` or `healthcheck.sh` ships only with `sudo ops/scripts/install.sh`.

## Rollback

```bash
sudo install -S -o root -g wheel -m 0755 /usr/local/libexec/beamapp/beamapp.prev /usr/local/bin/beamapp
sudo launchctl kickstart -k system/com.beamapp.server
curl -fsS http://127.0.0.1:8791/healthz
```

Browsers holding the new JavaScript get close code 4001 if the protocol version went backwards and show
"Reload to update".

## TURN spend spike

Signs: Cloudflare billing alert at 800 GB, or `turn.minted` climbing fast in `/debug/vars`.

1. Stop new relayed transfers now: set `"turn": {"enabled": false, ...}` in `config.json` and
   `sudo launchctl kickstart -k system/com.beamapp.server`. Direct transfers keep working.
2. **dashboard**: Realtime > TURN > the `beamapp` key > rotate (or delete) it. Credentials already handed out
   stop working.
3. Check `http.rate_limited` in `/debug/vars`: a steady climb means one address keeps hitting
   `rate.turnPerDayPerIp`. Lower it in `spec/params.json` and redeploy if many addresses share the load.
4. Re-enable with the new token file when understood.

The server also turns minting off by itself for the rest of the UTC day after `turn.dailyMintCap` mints.

## Abuse report

Sending is open to anyone (ADR-0013), so there is no account to suspend. Reports arrive at hello@ashwinsathian.com, the
published abuse contact (README, SECURITY.md), or through the GitHub repository (security advisories or issues).

1. Record: time of report, what was alleged, the slot id prefix and times from `server.log` if given.
   BeamApp never sees file contents or names, so there is nothing else to look up.
2. Reply within 48 hours. If the report is credible and ongoing, turn TURN off (above); if the service itself
   is being misused, stop it: `sudo launchctl bootout system/com.beamapp.server`.
3. Any abuse report is the ADR-0004 trigger to move BeamApp to its own registrable domain (`config.origin`
   and the tunnel ingress).

## Cloudflare notice (terms, abuse, suspension warning)

1. Read it fully. BeamApp's tunnel carries only the static app and signalling; file bytes never pass through
   it (they go peer to peer or through Cloudflare TURN, a paid product meant for this).
2. If asked to stop: `sudo launchctl bootout system/com.beamapp.cloudflared`. The service is then offline,
   because every transfer needs signalling.
3. Answer from the facts above; do not restart until resolved.

## Patching (monthly)

1. Pick a quiet time. `sudo launchctl kickstart -k system/com.beamapp.server` is not needed; just check no
   transfer is running (`/debug/vars` slot counts).
2. macOS updates: install, then `sudo fdesetup authrestart`.
3. cloudflared: `brew upgrade cloudflared`, then `sudo launchctl kickstart -k system/com.beamapp.cloudflared`
   (auto-update is off on purpose).
4. Go and npm dependencies: `make audit` in the repo; deploy as above.
