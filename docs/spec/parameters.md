# Parameters

The values live in `spec/params.json` (ADR-0010). This page says what each one means and why it has its value.
Change the JSON, not code; a change to `protocol` or `frame` values is a protocol version bump.

| Key | Value | Meaning and reason |
|---|---|---|
| `protocol.version` / `minAcceptedVersion` | 1 / 1 | sent in `join`, `hello`, `open`; server accepts the range |
| `frame.headerLen` / `tagLen` | 24 / 16 | protocol.md 4; GCM tag |
| `frame.chunkPlaintext` | 65,496 | header + chunk + tag = 65,536, the RFC 8841 default message size, so frames fit every browser |
| `frame.maxMessage` | 65,536 | asserted against `pc.sctp.maxMessageSize` at connect |
| `frame.ctrlMaxPlaintext` | 65,496 | control frames share the frame size |
| `transfer.windowChunks` | 256 | about 16 MiB unacknowledged; bounds receiver memory (engine.md 5) |
| `transfer.ackEveryChunks` / `ackEveryMs` | 16 / 100 | about 1 MiB or 100 ms per ack |
| `transfer.sendPauseBufferedBytes` / `sendResumeBufferedBytes` | 4 MiB / 1 MiB | data channel `bufferedAmount` gate; Chrome closes channels far above 16 MiB |
| `transfer.sourceRecheckChunks` | 256 | `stat()` the source every ~16 MiB and after any reconnect |
| `transfer.encryptInFlight` | 4 | pending `sealData` calls in the worker |
| `transfer.etaWindowMs` | 5,000 | EWMA window for speed and ETA |
| `transfer.turnFallbackAfterMs` | 2,500 | wait for direct ICE before requesting TURN (ADR-0002) |
| `transfer.textMaxBytes` | 32,768 | text and clipboard sends |
| `manifest.*` | see JSON | page and total limits enforced by sender and receiver (protocol.md 5.1) |
| `sink.swHighWaterBytes` / `swKeepAliveMs` | 4 MiB / 10 s | service-worker stream buffer and keepalive ping |
| `sink.blobMaxBytesDesktop` / `blobMaxBytesIOS` | 1 GiB / 300 MiB | last-resort Blob cap; M0 gate 9 measures and may change these |
| `sink.zip64WarnBytes` | 4 GiB − 1 | above this the zip needs Zip64; show the Archive Utility warning |
| `signalling.*` | see JSON | WebSocket limits and timers (server.md 1 `signal`) |
| `slot.*` | see JSON | slot TTLs and caps (server.md 1 `slots`) |
| `rate.*` | see JSON | per-IP limits (server.md 2). `turnPerDayPerIp` (20) keeps one address, or one IPv6 /48, from spending the whole `turn.dailyMintCap` and switching the relay off for everyone (ADR-0013) |
| `turn.credentialTtlSec` | 21,600 | 6 h: credentials can't be refreshed inside a live allocation (M0 gate 10 confirms) |
| `turn.maxMintsPerPeerPerSlot` / `dailyMintCap` | 2 / 200 | spend and leak bounds; the daily cap trips the kill switch until UTC midnight |
| `turn.billingAlertGbPerMonth` | 800 | set in the Cloudflare dashboard, not enforced by code |
| `server.readHeaderTimeoutMs` / `drainMs` | 5 s / 120 s | slowloris guard; graceful shutdown window |
