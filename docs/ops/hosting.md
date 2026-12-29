# Hosting BeamApp on this Mac

Exact steps to put BeamApp on `https://beam.ashwinsathian.com`. Run them in order. Every command that changes
the system is marked **sudo** or **dashboard** and is run by the owner. Later releases go out with `make deploy`
([runbook.md](runbook.md), Deploy), which an agent can run.

## What runs where

| Piece | Runs as | Started by | Config |
|---|---|---|---|
| `beamapp serve` | `_beamapp` | LaunchDaemon `com.beamapp.server` | `/usr/local/etc/beamapp/config.json` |
| `cloudflared` tunnel `beamapp` | `_beamapp` | LaunchDaemon `com.beamapp.cloudflared` | `/usr/local/etc/beamapp/cloudflared.yml` |
| Heartbeat (every 60 s) | `_beamapp` | LaunchDaemon `com.beamapp.heartbeat` | `/usr/local/etc/beamapp/heartbeat.url` |

Why LaunchDaemons: they start at boot without anyone logged in. The other tunnels on this Mac (yt, booklet,
brnr, thoughts, typester) are LaunchAgents and stop when the user session ends; BeamApp does not copy that.

Why a dedicated tunnel instead of adding a hostname to an existing one: each app on this Mac already has its
own tunnel, and a restart of a shared tunnel (for example while working on yt) would drop every BeamApp
signalling socket.

## 0. Preflight

```bash
lsof -nP -iTCP:8791 -sTCP:LISTEN     # must be empty, or show only beamapp
lsof -nP -iTCP:9091 -sTCP:LISTEN     # metrics port, same rule
```

**Known conflict (2026-11-10):** `caddy` for typester (`~/.typester/Caddyfile`) listens on `127.0.0.1:8791`.
Until the spec moves BeamApp's port, set `"listen"` in `config.json` and `service:` in `cloudflared.yml` to a
free port (for example `127.0.0.1:8791`) and keep the two in step. `install.sh` prints this warning too.

## 1. Power and updates

**sudo**: `ops/scripts/pmset.sh` (preview first with `--dry-run`). Sets, on AC power: no sleep, no disk sleep,
no standby, no Power Nap, restart after power failure, wake on network.

In System Settings > General > Software Update > Automatic Updates, turn off "Install macOS updates" (and
"Install Security Responses" if you want full control). Patch monthly (runbook, "Patching").

FileVault: an unattended reboot stops at the FileVault unlock screen and nothing starts until someone types
the password. For planned reboots use `sudo fdesetup authrestart`. For power cuts, a UPS (about 30 minutes)
on the Mac and the router is the mitigation.

## 2. Build and install

```bash
make build                                   # web build + Go binary at bin/beamapp
sudo ops/scripts/install.sh --dry-run        # read what it will do
sudo ops/scripts/install.sh                  # user, dirs, binary, config, log rotation, daemons
sudo launchctl kickstart -k system/com.beamapp.server
curl -fsS http://127.0.0.1:8791/healthz      # ok
```

`install.sh` is idempotent: re-running it upgrades the binary (keeping `beamapp.prev`), never overwrites
`config.json` or any other file beside it.

With `--allow-deploy` it also lets your account replace the server binary without a password. That is not root:
launchd runs the binary as `_beamapp`, which owns only its config, secrets and log files, not their folders. It does mean
that whoever controls your account can run code as `_beamapp` and read the TURN token there.

## 3. Tunnel and DNS

As your own user (not root), using the existing `~/.cloudflared/cert.pem`:

```bash
cloudflared tunnel create beamapp
cloudflared tunnel route dns beamapp beam.ashwinsathian.com
```

Then, **sudo**:

```bash
UUID=<uuid printed by tunnel create>
sudo install -o _beamapp -g _beamapp -m 0600 ~/.cloudflared/$UUID.json /usr/local/etc/beamapp/$UUID.json
sed "s/<TUNNEL_UUID>/$UUID/g" ops/cloudflared/config.yml.template > /tmp/beamapp-cloudflared.yml
sudo install -o _beamapp -g _beamapp -m 0600 /tmp/beamapp-cloudflared.yml /usr/local/etc/beamapp/cloudflared.yml
rm /tmp/beamapp-cloudflared.yml
sudo ops/scripts/install.sh                  # now also loads com.beamapp.cloudflared
curl -fsS https://beam.ashwinsathian.com/healthz
```

## 4. Cloudflare dashboard (zone ashwinsathian.com)

**dashboard**, for the hostname `beam.ashwinsathian.com` (use a Configuration Rule scoped to that hostname
where a setting is zone-wide, so other subdomains are untouched):

1. Speed > Optimization: **Rocket Loader off** (Configuration Rule: hostname equals `beam.ashwinsathian.com`,
   Rocket Loader off). Rocket Loader rewrites script tags and breaks the CSP.
2. Scrape Shield: **Email Address Obfuscation off** (Configuration Rule as above). It injects a script.
3. Zaraz: no tools loaded on this hostname (Zaraz > Settings > disable on `beam.ashwinsathian.com`, or leave
   Zaraz off for the zone).
4. Web Analytics: no automatic beacon injection for this hostname.
5. Caching: Cache Rule, hostname equals `beam.ashwinsathian.com` and URI path starts with `/api/` or equals
   `/ws` or `/sw.js` or `/` → **Bypass cache**. Hashed `/assets/*` and `/fonts/*` may be cached (they are
   immutable).
6. Security > WAF > Rate limiting rule: hostname equals `beam.ashwinsathian.com` and URI path starts with
   `/api/`, 60 requests per 10 seconds per IP, action Block for 1 minute. This is a coarse outer fence; the
   server enforces the exact limits.
7. SSL/TLS: Full (strict) is not needed for a tunnel; keep the zone default. Always Use HTTPS on. HSTS is
   set at the edge (SSL/TLS > Edge Certificates), max-age at least 6 months, include subdomains only if every
   subdomain is HTTPS.
8. Network: WebSockets on (default).

## 5. Cloudflare TURN (optional relay)

**dashboard**: Realtime > TURN Server > Create TURN key, name `beamapp`. Copy the key id and the API token.

```bash
printf '%s' '<api token>' | sudo tee /usr/local/etc/beamapp/turn.token >/dev/null
sudo chown _beamapp:_beamapp /usr/local/etc/beamapp/turn.token
sudo chmod 0600 /usr/local/etc/beamapp/turn.token
```

Edit `config.json` (with sudo): `"turn": { "enabled": true, "keyId": "<key id>", "apiTokenFile":
"/usr/local/etc/beamapp/turn.token" }`, then `sudo launchctl kickstart -k system/com.beamapp.server`.

**dashboard**: Notifications > Add > Billing / Usage alert for Realtime TURN at **800 GB per month**
(params `turn.billingAlertGbPerMonth`). The first 1,000 GB per month are free, then $0.05 per GB. There is no
spend cap on the key; the server's daily mint cap (`turn.dailyMintCap`) and kill switch are the controls.

## 6. Heartbeat monitor

Create a check at an external heartbeat service (for example healthchecks.io, period 1 minute, grace
3 minutes). **sudo**:

```bash
printf '%s' 'https://hc-ping.com/<uuid>' | sudo tee /usr/local/etc/beamapp/heartbeat.url >/dev/null
sudo chown _beamapp:_beamapp /usr/local/etc/beamapp/heartbeat.url && sudo chmod 0600 /usr/local/etc/beamapp/heartbeat.url
```

The heartbeat checks `127.0.0.1:8791/healthz` and the public `/healthz`, and reports `local_down` or
`tunnel_down` to `<url>/fail`.

## 7. Verify

- `https://beam.ashwinsathian.com` loads; DevTools console shows no CSP violations.
- Response headers on `/` include the CSP from `docs/spec/security.md` 4 unchanged (nothing injected).
- Log in, create a link, open it on a phone on mobile data, transfer a file.
- `curl -s http://127.0.0.1:9091/debug/vars` shows counters (never reachable from outside).
