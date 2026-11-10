# Open questions and how each was settled

Every question raised in planning, its answer, and who answered. "Owner action" items need the owner to do or
supply something; none of them blocks M0 or M1 implementation.

## Settled

| # | Question | Answer | By |
|---|---|---|---|
| 1 | Product name | BeamApp | owner |
| 2 | Dedicated domain before guests? | No. Run at `beam.ashwinsathian.com` with guests, under the controls and migration trigger in ADR-0004 | owner + ADR-0004 |
| 3 | Theme | Dark only for v1 | owner |
| 4 | Typography and motion source | ChatterMeter landing page profile (ADR-0008, docs/design/) | owner |
| 5 | TURN spend exposure | Accept Cloudflare TURN, minted only after direct ICE fails, with per-slot and daily caps, revocation and an 800 GB/month alert (ADR-0002) | planning |
| 6 | Owner authentication | Passphrase, argon2id hash in the config file, set with `beamapp passwd`. Passkeys in M2 | planning |
| 7 | Async delivery | Not in BeamApp (ADR-0001). The UI says both people need the page open | planning |
| 8 | Where state lives after a server restart | Nowhere: slots, sessions and invites are memory-only; open data channels keep going | ADR-0006 |
| 9 | WebSocket relay as an emergency fallback | No. Cloudflare terms and uplink (ADR-0002) | planning |
| 10 | Typed short codes | Not in v1 (ADR-0007) | planning |
| 11 | Repo location | `~/Documents/Personal/beamapp`, git initialised, no remote created | planning |
| 12 | Browser without WebRTC (blocked by policy or an extension) | Detect `RTCPeerConnection` absence or creation failure at load; show error `webrtc_unavailable` | adversarial review |
| 13 | LAN peers on networks that block mDNS | Chrome's mDNS host candidates fail; ICE tries server-reflexive pairs, then the TURN fallback. Measured in M0 gate 1; acceptable | adversarial review |
| 14 | Trusted Types enforcement | Report-only until M0 gate 14 shows Svelte's output is compatible (task SEC-TT) | adversarial review |
| 15 | WebKit in automated e2e | Run on the Mac; if Playwright WebKit cannot open a data channel, the Safari row is covered by the manual checklist | testing.md |

## Owner actions (not blocking implementation)

| # | Action | Needed before |
|---|---|---|
| A1 | Confirm the hostname `beam.ashwinsathian.com` and that the existing tunnel can take another ingress rule (docs/ops/hosting.md) | first deploy |
| A2 | Create a Cloudflare TURN key and API token; set the billing alert | M1 relay testing (M0 gate 4 and 10) |
| A3 | Choose the owner passphrase (`beamapp passwd`) | first deploy |
| A4 | Devices for the real-device checklist: an iPhone and an Android phone (the iOS Simulator on this Mac covers M0 gate 9 first) | M0 gate 9, M1 exit |
| A5 | An abuse contact address shown on the about page | M2 guest invites |
| A6 | Whether to create a private GitHub remote (CI workflows are ready but only run with a remote) | optional |
| A7 | A UPS for the Mac and router | optional, recommended |
