# Open questions and how each was settled

Every question raised in planning, its answer, and who answered. "Owner action" items need the owner to do or
supply something; none of them blocks M0 or M1 implementation.

## Settled

| #   | Question                                                   | Answer                                                                                                                                    | By                 |
| --- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| 1   | Product name                                               | BeamApp                                                                                                                                   | owner              |
| 2   | Dedicated domain before guests?                            | No. Run at `beam.ashwinsathian.com` with guests, under the controls and migration trigger in ADR-0004                                     | owner + ADR-0004   |
| 3   | Theme                                                      | Dark only for v1                                                                                                                          | owner              |
| 4   | Typography and motion source                               | ChatterMeter landing page profile (ADR-0008, docs/design/)                                                                                | owner              |
| 5   | TURN spend exposure                                        | Accept Cloudflare TURN, minted only after direct ICE fails, with per-slot and daily caps, revocation and an 800 GB/month alert (ADR-0002) | planning           |
| 6   | Owner authentication                                       | Passphrase, argon2id hash in the config file, set with `beamapp passwd`. Passkeys in M2                                                   | planning           |
| 7   | Async delivery                                             | Not in BeamApp (ADR-0001). The UI says both people need the page open                                                                     | planning           |
| 8   | Where state lives after a server restart                   | Nowhere: slots, sessions and invites are memory-only; open data channels keep going                                                       | ADR-0006           |
| 9   | WebSocket relay as an emergency fallback                   | No. Cloudflare terms and uplink (ADR-0002)                                                                                                | planning           |
| 10  | Typed short codes                                          | Not in v1 (ADR-0007)                                                                                                                      | planning           |
| 11  | Repo location                                              | `~/Documents/Personal/beamapp`, git initialised, no remote created                                                                        | planning           |
| 12  | Browser without WebRTC (blocked by policy or an extension) | Detect `RTCPeerConnection` absence or creation failure at load; show error `webrtc_unavailable`                                           | adversarial review |
| 13  | LAN peers on networks that block mDNS                      | Chrome's mDNS host candidates fail; ICE tries server-reflexive pairs, then the TURN fallback. Measured in M0 gate 1; acceptable           | adversarial review |
| 14  | Trusted Types enforcement                                  | Report-only until M0 gate 14 shows Svelte's output is compatible (task SEC-TT)                                                            | adversarial review |
| 15  | WebKit in automated e2e                                    | Run on the Mac; if Playwright WebKit cannot open a data channel, the Safari row is covered by the manual checklist                        | testing.md         |

## Owner actions (not blocking implementation)

| #   | Action                                                                                                                       | Needed before                       |
| --- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| A1  | Create the dedicated `beamapp` tunnel and the DNS route for `beam.ashwinsathian.com` (docs/ops/hosting.md, ADR-0011)         | first deploy                        |
| A2  | Create a Cloudflare TURN key and API token; set the billing alert                                                            | M1 relay testing (M0 gate 4 and 10) |
| A3  | Choose the owner passphrase (`beamapp passwd`)                                                                               | first deploy                        |
| A4  | Devices for the real-device checklist: an iPhone and an Android phone (the iOS Simulator on this Mac covers M0 gate 9 first) | M0 gate 9, M1 exit                  |
| A5  | An abuse contact address shown on the about page                                                                             | M2 guest invites                    |
| A6  | Whether to create a private GitHub remote (CI workflows are ready but only run with a remote)                                | optional                            |
| A7  | A UPS for the Mac and router                                                                                                 | optional, recommended               |

## Raised during implementation (open, owner to settle)

All from task ENG-NAMES, `docs/spec/sinks.md` section 5, implemented in `web/src/engine/names.ts`. Behaviour below is what the code does today; none was changed in the cleanup pass.

| #   | Question                                                                                                                     | Readings                                                                                                                                                                         | Recommendation                                                                                                         |
| --- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Q1  | Lone surrogates (rule 2)                                                                                                     | (a) rule silent, leave them (FSA maps them to U+FFFD, so two names collide on disk); (b) replace with U+FFFD up front                                                            | (b), current code. Allocator dedupe then sees the real collision                                                       |
| Q2  | Second NFC pass after stripping (rule 2)                                                                                     | (a) NFC once before strip; (b) NFC again after strip, since removing a control or bidi char can join a base and a combining mark                                                 | (b), current code. Output is always NFC, so dedupe folds match what is written                                         |
| Q3  | `CON .txt` (rule 2 reserved names)                                                                                           | (a) literal: base is `CON ` , not reserved, leave it; (b) strip trailing `[. ]` from the base before the reserved test, giving `_CON .txt`                                       | (b), current code. Windows treats `CON .txt` as the device; the literal reading would write an unusable file           |
| Q4  | `MAX_EXT_BYTES = 16` and `MAX_PATH_UNITS = 260` are not in `spec/params.json` or the frontend.md 8 table                     | (a) add both to params.json and the table; (b) keep as named exported constants in names.ts                                                                                      | (a) when the owner next edits protected specs; until then (b), both exported                                           |
| Q5  | Superscript reserved names (`COM¹`, `LPT²`) and fold gaps (`toLocaleLowerCase('und')` vs APFS/NTFS, e.g. `ΑΣ`/`ασ`, `ſ`/`s`) | (a) extend the regex and fold in the allocator to mirror every filesystem; (b) rely on the FSA create-time on-disk collision check (SINK-FSA) to catch what the allocator misses | (b). Mirroring each filesystem's table is unbounded; the sink must handle a collision error on create by re-allocating |
