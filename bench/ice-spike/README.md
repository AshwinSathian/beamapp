# SPIKE-ICE: direct WebRTC success with no TURN

Throwaway. Answers plan task SPIKE-ICE (design section 3 item 3, section 15 q4). Two real phones open one link, tap
Start, and run 20 attempts. Each attempt is a new `RTCPeerConnection` on both sides, STUN only
(`stun:stun.cloudflare.com:3478`), no TURN. Run from `bench/ice-spike/`. Nothing to install.

Page: `../dc-throughput.html` (imported into the Worker as text; the Worker serves it only with the secret).
Worker `beam-ice-spike` on workers.dev, no routes, no account ID in any file. The rendezvous Durable Object
relays messages without parsing, logging or storing them (they hold IP addresses), has zero storage rows, allows
2 sockets per room, 32 KiB per message and 5,000 messages per socket.

## 1. Local check (no account contact)

```sh
export SPIKE_SECRET=$(openssl rand -hex 24)
wrangler dev --local --port 8799 --var SPIKE_SECRET:$SPIKE_SECRET
```

Open `http://127.0.0.1:8799/?k=<secret>&n=3` in two browser windows. Wrong or missing `k` gives 403.
`wrangler deploy --dry-run` bundles without deploying.

## 2. Deploy (owner)

```sh
wrangler deploy
printf %s "$SPIKE_SECRET" | wrangler secret put SPIKE_SECRET
```

The Worker answers 503 until the secret exists. Deploy prints `https://beam-ice-spike.<subdomain>.workers.dev`.
Build the link (keep the secret out of shared chats you do not trust):

```
https://beam-ice-spike.<subdomain>.workers.dev/?k=<secret>&r=<any 4-24 chars a-z0-9>
```

The `r` part is the room. If you leave it out, the page invents one and shows the full link to copy.

## 3. The runs (20 attempts each, about 10 minutes)

Turn Wi-Fi off on a phone that is meant to be on a carrier. Keep both screens on and the page in front until it
says Finished (the page asks for a screen wake lock, but do not rely on it).

1. **Carrier to carrier.** Phone 1 on carrier A, phone 2 on a different carrier B. Send the link to phone 2
   (message to yourself), open it on both. On phone 1 pick "carrier A", on phone 2 "carrier B", tap Start on both.
2. **Carrier to home.** Phone 1 on carrier A (Wi-Fi off), phone 2 on home Wi-Fi. Labels "carrier A" and
   "home Wi-Fi". Open a fresh room (change `r`) so the old run is not reused.
3. Tap "Copy results" on either phone (both hold the same data) and paste the JSON into
   `bench/ice-no-turn.md`. Do not paste anything else from the page.

Both phones should be from the same run (same `at`). If a phone sleeps or loses signalling, the run still
completes and the attempt is recorded with its stage. A carrier that puts both phones behind one NAT (or two phones
of one carrier) is not carrier-to-carrier; use different carriers.

Optional URL settings (the first device to join as leader decides): `&n=<attempts>` default 20, `&t=<seconds>`
per-attempt timeout default 15.

Failure stages: `no_candidates` (no local candidate gathered), `checking_failed` (ICE state failed),
`timeout` (still checking or never connected), `data` (channel opened, round trip or 1 MiB checksum failed),
`signalling` (the rendezvous dropped or the answer never arrived), `error` (a browser call threw).

## 4. Delete

```sh
wrangler delete
```

(Owner action. Also delete the Worker's secret with it.)
