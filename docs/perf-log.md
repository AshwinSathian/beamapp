# Performance log

Results of the procedures in `docs/testing.md` and `docs/release-checklist.md`. One section per run: date,
machine, browsers, network, what was measured, numbers. Device runs (phones, a second machine on a real
network) are still missing: every budget in `docs/product.md` stays unmeasured until they are here.

## 2026-12-19: M-PIPE on loopback (audit plan, phase P3)

Owner's Mac, headless Playwright browsers (Chromium 1254, Firefox 1572), one machine, loopback ICE, no TURN.
Each figure is one run of 256 MiB unless noted; MB/s is MiB per second.

### Blob read speed by read size (256 MiB picked file)

| Read size | Chromium | Firefox | WebKit |
|---|---|---|---|
| 64 KiB (one chunk) | 379 | 587 | 313 |
| 1 MiB | 1479 | 1174 | 2188 |
| 4 MiB | 2083 | 1533 | 2639 |

### RTCDataChannel throughput, two peer connections in one page

| Configuration | Chromium | Firefox |
|---|---|---|
| Raw channel, 16 KiB messages | 40 | 21 |
| Raw channel, 64 KiB messages | 41–42 | 25–27 |
| Raw channel, 256 KiB messages | 42 | 27 |
| 64 KiB messages, AES-GCM seal before send and open on receipt | 43 | 22 |
| Full Beam, 512 MiB file, two browser contexts, service-worker download (4 runs) | 31–33 | not run |
| Full Beam as above with 1 MiB blob reads (read-ahead) (2 runs) | 32–33 | not run |

### What it decides

- The browser's SCTP stack is the ceiling on this path: message size does not move it, and AES-GCM costs
  nothing measurable. `PERF-FRAME` (bigger frames, a protocol change) is not worth doing.
- Read-ahead made no end-to-end difference: the read is fast next to the channel. `PERF-READAHEAD` was
  built, measured and removed.
- Full Beam reaches about 76 % of the raw channel in Chromium. That gap bounds what `PERF-COALESCE` and
  `PERF-DC-WORKER` could win here; they wait for device runs that show the pipeline, not the channel, as the
  limit (a slow phone CPU could).
- Splitting the app chunk by route (`PERF-SPLIT`) was measured on the build and dropped: a receiver would load
  about 68 KB instead of 73 KB gzipped, but the route chunk would only be requested after `app.js` runs, one
  more round trip on a phone.
