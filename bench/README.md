# Benchmarks (M0 spike and release checks)

M0 is throwaway code that answers the questions in docs/testing.md section 4 before product code is written.
Nothing here ships. Results go in `docs/m0-results.md` (M0) and `docs/perf-log.md` (releases).

## Layout

```
bench/
  dc-throughput.html   one page, two roles (?role=s / ?role=r), manual copy-paste or the dev signalling server
  sw-download.html     service-worker stream download of N GiB of generated data (Safari/Firefox/iOS)
  ice-fallback.md      how to force the TURN path (block UDP with pfctl on the Mac, or a guest Wi-Fi)
  results-template.md  table to fill per run
```

These files are created by plan task M0-SPIKE.

## Procedure for each gate

1. Record devices, OS and browser versions, network (Wi-Fi standard, wired, distance), and an `iperf3` baseline
   between the same two devices (`brew install iperf3`; `iperf3 -s` on one, `iperf3 -c <ip> -t 20` on the other).
2. Run each measurement 5 times; report median and worst.
3. Throughput: 1 GiB generated in the sender (no disk reads), receiver discards after hashing, Mbps from first
   to last byte.
4. Memory: Chrome DevTools Memory panel or `performance.measureUserAgentSpecificMemory()` where available.
5. Connect time: link open to first byte, measured with `performance.now()` on both sides via the signalling clock
   offset.
6. Integrity: SHA-256 of the received bytes vs the sender's.

## Pass/fail

The gates and thresholds are in docs/testing.md section 4. A failed gate goes to the owner with a proposed change
to the budget or the design before M1 starts.
