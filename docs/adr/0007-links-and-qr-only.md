# ADR-0007: Links and QR codes only; emoji code is a cross-check

Status: accepted, 2026-11-10

## Decision
A transfer is shared as `https://beam.ashwinsathian.com/r/<slotId>#<K_link>` or its QR code. Single use: the slot
burns on the first claim, and a claim needs a click. Five emoji derived from the key schedule show on both
screens as a human cross-check; they do not protect against a leaked link (the holder derives the same emoji).
The Allow prompt (with the receiver's browser and OS label) is the real control.

## Rejected
Typed word codes (need a PAKE; deferred to an optional M3 with CPace and outside review); 64-character codes.
