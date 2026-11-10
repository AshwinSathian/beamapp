# ADR-0011: LaunchDaemon on the Mac with a dedicated tunnel

Status: accepted, 2026-11-10

## Decision
`beamapp` runs as a LaunchDaemon under a dedicated `_beamapp` user, bound to 127.0.0.1:8791. A dedicated `beamapp`
`cloudflared` tunnel, also a LaunchDaemon, routes `beam.ashwinsathian.com` to it (every app on this Mac has its
own tunnel; sharing one would let another app's restart drop BeamApp's sockets). pmset keeps the Mac awake; planned
reboots use `fdesetup authrestart`; a UPS covers short outages. Details: docs/ops/.

## Rejected
LaunchAgent (needs a logged-in GUI session; fails after FileVault reboot), an ingress rule on another app's
tunnel (couples restarts),
binding non-loopback (lets LAN hosts spoof CF-Connecting-IP).
