# Direct ICE without TURN (SPIKE-ICE)

Every field is **not measured** until the owner runs `bench/ice-spike/` (see its README). Nothing here is an
estimate. Paste the "Copy results" JSON from each run into the blocks below.

## Environment

| Field | Value |
|---|---|
| Run date (UTC) | not measured |
| Phone 1 (model, OS, browser version) | not measured |
| Phone 2 (model, OS, browser version) | not measured |
| Carrier A / carrier B | not measured |
| Home network (ISP, router, IPv6 on/off) | not measured |
| STUN used | stun:stun.cloudflare.com:3478 (no TURN) |

## Run 1: carrier A to carrier B

| Field | Value |
|---|---|
| Attempts | not measured |
| Direct successes | not measured |
| **Success rate** | not measured |
| Failures by stage (`no_candidates`, `checking_failed`, `timeout`, `data`, `signalling`, `error`) | not measured |
| Selected pair counts (`stages`/`pair` in the JSON) | not measured |
| Median time to connect (ms) | not measured |
| Median 1 MiB throughput (kbps) | not measured |
| Relay candidate seen (`relaySeen`, must be false) | not measured |
| Attempts with a signalling drop (`sd` above 0) | not measured |

Results JSON: not measured

## Run 2: carrier A to home network

| Field | Value |
|---|---|
| Attempts | not measured |
| Direct successes | not measured |
| **Success rate** | not measured |
| Failures by stage | not measured |
| Selected pair counts | not measured |
| Median time to connect (ms) | not measured |
| Median 1 MiB throughput (kbps) | not measured |
| Relay candidate seen (must be false) | not measured |
| Attempts with a signalling drop | not measured |

Results JSON: not measured

## Reading for design section 15 q4

| Field | Value |
|---|---|
| Combined direct success rate | not measured |
| Failure share that a TURN relay would fix (everything except `signalling` and `error`) | not measured |
| Decision | not measured |
