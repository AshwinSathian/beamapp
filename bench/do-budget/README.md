# SPIKE-DO: Durable Object budget measurements

Throwaway. Answers plan task SPIKE-DO (design section 3.4, 3.5, 12, "Spike 1"). Node 24, wrangler 4.x, nothing to
install. Run everything from `bench/do-budget/`.

**This runs on your real Cloudflare account.** The free quotas (100,000 DO requests/day, 100,000 Worker
requests/day, 13,000 GB-s/day, all reset 00:00 UTC) are shared with every other Worker on the account. The driver
refuses any run whose projection plus earlier runs today (tracked in `$TMPDIR/beam-do-budget-ledger.json`) passes
25% of any limit, and caps any run at 3,900 s. Check the dashboard for what else is using the account today before
you start. Projected use of the whole sequence below is about 4,150 DO requests (4.2%), 40 Worker requests, and
560 GB-s (4.3%), pessimistic.

## 0. Environment

```sh
cd bench/do-budget
export CLOUDFLARE_ACCOUNT_ID=<your 32-hex account id>   # from the dashboard; never written to a file
export SPIKE_SECRET=$(openssl rand -hex 24)             # keep it in this shell only
wrangler login                                           # if not already
```

## 1. Local checks (no account contact)

```sh
wrangler dev --local --port 8799 --var SPIKE_SECRET:$SPIKE_SECRET     # terminal A
node drive.mjs smoke --base http://127.0.0.1:8799                    # terminal B: expect ALL PASS
node drive.mjs ip    --base http://127.0.0.1:8799                    # plan step 4: CF-Connecting-IP under dev --local
```

## 2. Deploy and set the secret

The Worker answers 503 until the secret exists, and 403 for a wrong one, both before any Durable Object is
addressed.

```sh
wrangler deploy
printf %s "$SPIKE_SECRET" | wrangler secret put SPIKE_SECRET
export SPIKE_BASE=https://beam-do-budget-spike.<your-subdomain>.workers.dev   # URL printed by deploy
node drive.mjs ip                       # deployed CF-Connecting-IP; also proves the secret works
node drive.mjs smoke                    # same smoke test, deployed
```

Every mode accepts `--dry-run` to print its projection and exit without touching the network.

## 3. Measurements, in order

Run them one at a time with at least 10 minutes between runs, so the metric windows do not overlap (a pinned
object bills for up to ~140 s after its last event). Do not run other traffic against this Worker meanwhile. Each
run prints `RUN SUMMARY` JSON with exact counts sent and a `queryWindow`; paste both into
`docs/m0-v2-results.md`.

**3a. Idle-disconnect threshold (step 4), ~20 min.** One socket per client-ping interval; 0 is fully silent.
Records when Cloudflare closes each socket.

```sh
node drive.mjs idle --seconds 1200 --intervals 0,30,60,120,240,480
```

Set `signalling.keepaliveMs` to the longest interval that survived with margin (never the edge).

**3b. GB-s per wake (steps 1 and 2), 1 hour.** 20 tabs over 4 objects, 45 s keepalives, one isolated join/leave
burst per object every 150 s (about 96 wakes).

```sh
node drive.mjs wakes --tabs 20 --rooms 4 --seconds 3600 --keepalive 45 --wake-every 150
```

**3c. Pinning cliff (step 2 variant), 15 min.** One real message every 9 s on 2 objects.

```sh
node drive.mjs pin --rooms 2 --seconds 900 --every 9
```

**3d. 20:1 ratio (step 3), ~2 min.** Exactly 2,000 real messages on one socket. The driver prints the exact count
sent; compare with the DO request metric for the window.

```sh
node drive.mjs ratio --messages 2000 --rate 25
```

## 4. Read the metrics

Cloudflare's GraphQL Analytics API needs an API token, not the wrangler OAuth login (its scopes include account
read and workers write but no analytics scope). Create a **custom token with Account > Account Analytics > Read**
at dashboard > My Profile > API Tokens, scoped to this account:

```sh
export CLOUDFLARE_API_TOKEN=<that token>
node drive.mjs metrics --introspect     # lists the real field names of the two DO datasets
node drive.mjs metrics --since <startedAt> --until <queryWindow end> --wakes <wakeBurstsSent>
```

Datasets read: `durableObjectsPeriodicGroups` (duration, WebSocket messages) and
`durableObjectsInvocationsAdaptiveGroups` (requests). The docs page lists the dataset names but not the duration
or message field names, so `metrics` discovers them by introspection and requests every scalar under `sum{}` and
`max{}`. If it prints a GraphQL error, keep the output of `--introspect` and the error; the dashboard path below
is the fallback.

**Fallback without a token:** dashboard > Workers & Pages > Durable Objects > `beam-do-budget-spike` namespace >
Metrics (requests, WebSocket messages, duration, set the time range to the run window), and dashboard > Billing >
Usage (billed requests, which apply the 20:1 ratio) the next day. Account-wide numbers include other Workers; the
namespace page does not.

**Reading 3d honestly.** The pricing docs say the 20:1 ratio affects billing only, not DO metrics. So the metric
will most likely show ~2,000 whichever way quota is enforced, and the Billing > Usage figure (~100) is the billed
view. Whether the free-plan quota counter uses 1:1 or 20:1 is only observable by hitting the limit, which this
spike will not do. Record both numbers and say that.

## 5. Teardown

```sh
wrangler delete --name beam-do-budget-spike
```

This removes the Worker. The docs do not say what `wrangler delete` does to the Durable Object namespace, so
check dashboard > Workers & Pages > Durable Objects afterwards. The object stores zero rows, so a leftover
namespace holds nothing; if it remains, delete it there. The class/migration lives only in `wrangler.toml` and
the deployed Worker, and goes with them. Then revoke the API token, unset `SPIKE_SECRET`, and delete
`$TMPDIR/beam-do-budget-ledger.json`.

## 6. Stress suite (`stress.mjs`): behavioural evidence, no analytics token

Replaces the metrics evidence with tests of the assumptions themselves, against the deployed Worker. Needs the
instrumented `worker.ts` (`info`, `who`, `echo`, `att`, `close` messages; per-instance `instanceId`), so **deploy
it once, and only when no `drive.mjs` run is in progress** (a deploy closes every open socket). Then:

```sh
node stress.mjs all --dry-run          # projection only, no network
node stress.mjs all                    # T1-T9, T11, about 27 min; ledger shared with drive.mjs, 25% cap
node stress.mjs T2,T6                  # any subset
node stress.mjs watch --sockets 3 --seconds 900   # T10: run it, then redeploy by hand; prints close codes and reconnect times
```

T1 hibernation ladder, T2 auto-response does not wake, T3 pinning cliff, T4 state across hibernation, T5 churn at
the 24 cap, T6 abrupt death (SIGKILL and SIGSTOP children), T7 attachment/message/close-code limits, T8 cold vs
warm latency, T9 fan-out, T11 reconnect storm. Knobs: `--ladder`, `--cycles`, `--ping-seconds`,
`--pin-intervals`, `--pin-seconds`, `--silence`, `--cap`, `--churn-seconds`, `--stop-seconds`, `--big` (adds
32 MiB message probes), `--keepalive` (seconds, default 10, 0 = silent: Cloudflare drops silent sockets with 1006
every few minutes), `--max-drops` (unexpected 1006s tolerated per test, default 3; each reruns that sample on fresh
sockets and shows as `drops=<n>`). `watch --ping` is the keepalive under test there (0 = silent). Local runs (`wrangler dev --local --port 8811 --var SPIKE_SECRET:x`) never touch the ledger.
