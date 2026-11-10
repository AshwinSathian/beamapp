# ADR-0002: Cloudflare TURN on demand, no WebSocket data relay

Status: accepted, 2026-11-10

## Context
Some network pairs cannot connect directly. v1 of the plan relayed file bytes over a WebSocket through the Mac and
the Cloudflare tunnel.

## Decision
Start ICE with Cloudflare STUN only. If ICE has not connected 2,500 ms after the answer (or fails earlier), both
peers request short-lived Cloudflare TURN credentials from the server and the sender restarts ICE with them.
Credentials: 6 h TTL, at most 2 per peer per slot, a daily mint cap that trips a kill switch, revoked when the
slot closes after both peers said bye, port-53 URLs dropped. Billing alert at 800 GB/month.

## Rejected
- WebSocket relay through the tunnel: Cloudflare's CDN terms restrict large non-HTML payloads through the proxy;
  a violation could suspend the zone and every sibling app; it also saturates the home uplink.
- coturn on the Mac: needs a UDP port forward, fails behind CGNAT, cannot use the tunnel.
- TURN always on: allocations and credentials for transfers that never need them; larger leak exposure.

## Consequences
Relay cases start about 2.5 s later. Spend is uncapped by Cloudflare; the controls above bound it in practice.
If Cloudflare TURN becomes unavailable, BeamApp works only where direct connections work.
