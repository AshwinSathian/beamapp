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

Logs never contain IPs, tokens, invite tokens, passphrases, file names or signalling payloads. If you see one,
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

1. `make ci` green on the commit you deploy.
2. `make build`, then `shasum -a 256 bin/beamapp` and note the hash with the commit.
3. `sudo ops/scripts/install.sh` (waits up to 140 s for healthz; copies the old binary to `/usr/local/bin/beamapp.prev`, then
   `launchctl kickstart -k`). The server drains for up to 120 s: peer-to-peer transfers already running are
   unaffected; signalling clients reconnect with their resume token.
4. Smoke: `curl -fsS https://beam.ashwinsathian.com/healthz`, then send a 1 MB file to your phone.
5. Anything wrong: Rollback.

## Rollback

```bash
sudo cp -p /usr/local/bin/beamapp.prev /usr/local/bin/beamapp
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
3. Review guest invites (owner UI, Invites) and revoke any you do not recognise.
4. Re-enable with the new token file when understood.

The server also turns minting off by itself for the rest of the UTC day after `turn.dailyMintCap` mints.

## Abuse report

1. Revoke the invite involved, or all invites if unknown (owner UI, Invites).
2. Record: time of report, what was alleged, the slot id prefix and times from `server.log` if given.
   BeamApp never sees file contents or names, so there is nothing else to look up.
3. Reply within 48 hours. If the report is credible and ongoing, turn off guest invites and TURN until resolved.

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

## Owner passphrase reset

```bash
sudo /usr/local/bin/beamapp passwd -config /usr/local/etc/beamapp/config.json
sudo launchctl kickstart -k system/com.beamapp.server   # also logs out every session (sessions are in memory)
```

## Locked out by the login throttle

Five failures from one IP block that IP for 15 minutes. Wait, or restart the server (throttle state is in
memory). Global attempts beyond 60 per hour are delayed by 10 s each, never refused.

## Cloudflare rate-limit rule for /api/login

The server serialises logins and caps its queue (open-questions Q42), but no server-side design can promise the owner is never locked out by a distributed attacker. In the Cloudflare dashboard add a rate-limiting rule (WAF > Rate limiting rules) on `URI Path equals /api/login`, for example 10 requests per 10 minutes per IP, action Block. Do not use a Managed Challenge on `/api/login`: it cannot be solved by a `fetch` POST and would block every login. Any challenge belongs on the HTML page `/` instead.
