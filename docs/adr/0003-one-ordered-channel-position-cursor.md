# ADR-0003: One ordered reliable data channel and a position cursor

Status: accepted, 2026-11-10

## Context
v1 striped data over 4 channels with a reorder window. Review found all channels share one SCTP association and
congestion window, so striping gains roughly nothing while adding the riskiest code. v2 kept a per-file bitmap
with SACK ranges.

## Decision
One ordered, reliable data channel. The receiver keeps a single position `(fileIdx, next)` that advances only
after a chunk is written. Frames below the position are dropped as resends; frames above it are a protocol
error. Acks carry the position. Resume after a new channel restarts sending from the receiver's position under a
new epoch. Flow control is a fixed 256-chunk window of unacknowledged chunks.

## Why this is safe
Within one channel SCTP delivers every message in order or the channel closes. Sinks write sequentially. So
holes cannot exist; a bitmap and SACK would describe a state that never occurs.

## Rejected
Striping (measured again in M0 with separate peer connections, kept only at ≥ 1.5x and only if one connection is
below 70% of the link); SACK/bitmap; unordered channels.
