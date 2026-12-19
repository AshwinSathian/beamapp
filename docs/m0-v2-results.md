# M0 v2 results (SPIKE-DO)

Every field in the tables below is **not measured** until the owner runs `bench/do-budget/` (see its README).
Nothing in them is an estimate. Fill from the `RUN SUMMARY` JSON and the metrics output; record dates in UTC.

## 0. Findings recorded from the November 2026 spike session

The spike ran on real Cloudflare (`workers.dev`, one home network, one day). Its results were reported in the
session and never written here; they are copied from that record, not re-measured.

- Objects hibernate after about 10 s idle. Auto-responded pings neither wake nor pin an object; a real message
  every 9 s or less keeps one awake. Rosters rebuilt from socket attachments survive hibernation.
- Sockets terminating at a Durable Object dropped with close 1006: none per socket-hour at a keepalive of 12 s or
  less, about 4 at 13-15 s, 6-13 at 30 s, in every region tried. A plain Worker WebSocket on the same path never
  dropped. Cause unknown. The design's 45 s keepalive is not usable; plan value is 10 s pending `M-DO`.
- A frozen client stayed in the roster for the full 180 s test: staleness must be decided by the object.
- GB-s per wake was not measured. The account is on Workers Paid, not the free plan the design assumed.

Re-run on the production hostname from a second network before the keepalive is fixed in params
(`docs/plan/2026-12-19-audit-and-completion-plan.md`, task `M-DO`).

## Environment

| Field | Value |
|---|---|
| Run date (UTC) | not measured |
| wrangler version (deploy) | not measured |
| wrangler version (local dev) | not measured |
| Node version | not measured |
| Workers plan | not measured |
| Cloudflare colo / region of the objects | not measured |
| Other traffic on the account during runs | not measured |

## 1. GB-s per wake (plan steps 1, 2) - run `wakes`

| Field | Value |
|---|---|
| startedAt / query window | not measured |
| Tabs / objects / keepalive s / wake-every s | not measured |
| Wake bursts sent (`wakeBurstsSent`) | not measured |
| Keepalive pings sent | not measured |
| Metric: total duration (field name and unit) | not measured |
| Metric: total DO requests | not measured |
| **GB-s per wake** (total / bursts) | not measured |
| Reading it matches | not measured (handler-only / until-hibernation at ~10 s) |
| Daily users at breaking point implied | not measured |

## 2. Pinning cliff - run `pin`

| Field | Value |
|---|---|
| startedAt / query window | not measured |
| Objects / tick interval s / seconds | not measured |
| Ticks sent | not measured |
| Metric: total duration | not measured |
| GB-s per object per hour implied | not measured |
| Pinned (duration ~ wall clock x 0.125 GB)? | not measured |

## 3. 20:1 ratio (plan step 3) - run `ratio`

| Field | Value |
|---|---|
| startedAt / query window | not measured |
| Messages sent (exact, from summary) | not measured |
| Upgrades sent | not measured |
| DO requests metric for the window | not measured |
| Billing > Usage requests for the same day (next day) | not measured |
| Metric / messages | not measured |
| Conclusion on free-plan quota enforcement | not measured (the metric alone cannot show enforcement; limit was not exhausted) |

## 4. Idle-disconnect threshold (plan step 4) - run `idle`

| Client ping interval s | Closed by Cloudflare? | Closed after s | Close code / reason | Held s |
|---|---|---|---|---|
| 0 (silent) | not measured | not measured | not measured | not measured |
| 30 | not measured | not measured | not measured | not measured |
| 60 | not measured | not measured | not measured | not measured |
| 120 | not measured | not measured | not measured | not measured |
| 240 | not measured | not measured | not measured | not measured |
| 480 | not measured | not measured | not measured | not measured |

| Field | Value |
|---|---|
| Longest surviving interval | not measured |
| `signalling.keepaliveMs` chosen | not measured |

## 5. CF-Connecting-IP (plan step 4) - run `ip`

| Target | `cfConnectingIp` present | Wrangler version |
|---|---|---|
| `wrangler dev --local` | not measured | not measured |
| deployed Worker | not measured | not measured |

## 6. Decision

| Field | Value |
|---|---|
| Pessimistic reading confirmed? | not measured |
| Owner decision (Workers Paid floor vs lower capacity target) | not measured |
