# Operational security

## Secrets and where they live

| Secret | Location | Owner | Mode | Rotation |
|---|---|---|---|---|
| Cloudflare TURN API token | `/usr/local/etc/beamapp/turn.token` | `_beamapp` | 0600 | dashboard rotate, replace file, restart |
| Tunnel credentials | `/usr/local/etc/beamapp/<uuid>.json` | `_beamapp` | 0600 | `cloudflared tunnel delete` and recreate if leaked |
| Heartbeat URL | `/usr/local/etc/beamapp/heartbeat.url` | `_beamapp` | 0600 | regenerate the check |
| Slot tokens, resume tokens | server memory only | | | gone on restart |

Directory `/usr/local/etc/beamapp` is 0750 `root:_beamapp`. The server refuses to start (production mode) if
`config.json` or the token file has any group or other permission bit.

Never put a secret in: a LaunchDaemon plist (world-readable), the repo, a command line (visible in `ps`),
or shell history (use `printf '%s' ... | sudo tee`, as in hosting.md, and clear the line if needed).

## Process isolation

- `_beamapp` is a hidden system user with no shell and no home (`/var/empty`). It owns only its config
  and log files; root owns their folders, so it cannot replace one with a link.
- The server binds only loopback (`127.0.0.1:8791`, metrics `127.0.0.1:9091`) and refuses a non-loopback
  address unless `dev` is true. The only path in from the internet is the tunnel.
- `CF-Connecting-IP` is trusted only from loopback, so a LAN host cannot fake its address to dodge limits.

## What the server can and cannot see

It can see: slot ids, tokens it issued, the public ECDH keys, timing and sizes of signalling messages, the
client IP (used in memory for rate limits, never logged).

It cannot see: file contents, file names or sizes, the link key in the URL fragment, SDP or ICE candidates
(sealed), anything sent over the data channel. Whoever controls this Mac can, however, change the JavaScript
it serves; that is the residual trust assumption (docs/spec/security.md).

## Logs

Structured JSON with the fields listed in server.md 4. Rotated by newsyslog at 10 MB, 7 kept. Crash dumps can
land in `/Library/Logs/DiagnosticReports`; they hold process memory, which may include tokens of live slots.
They are root-readable only; delete them after reading.

## Incident triggers

- Any secret above appears in a log, a commit, a screenshot or a chat: rotate it at once (table above).
- `slot.created` or `turn.minted` rising far above normal use: anyone may send (ADR-0013), so this is load, not
  a breach. Follow the runbook's TURN spend spike if relay mints climb; a Cloudflare rate-limiting rule on
  `POST /api/slots` per IP is the next lever if one network floods slot creation.
