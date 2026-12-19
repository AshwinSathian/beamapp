# BeamApp: product definition

## What it is

BeamApp sends files from one browser to another. Neither person installs anything. The only thing that lands on
a device is the file that was sent. The service runs on the owner's Mac at `beam.ashwinsathian.com` and anyone
who opens it can send (ADR-0013).

It is a **live** tool: both people have the page open at the same time. It does not store files for later.
The first screen says so.

## Who uses it and when

- Anyone moving files between their own devices (phone to laptop, laptop to a friend's laptop on the same Wi-Fi)
  without cables, cloud uploads, accounts or app installs.
- The person they send a link to, who receives on whatever browser they have.

## Goals and budgets

| Goal | Budget (measured in M0 and every release) |
|---|---|
| Fast start | link open to first byte: LAN p50 ≤ 1.5 s, p95 ≤ 3 s; internet p50 ≤ 3 s, p95 ≤ 6 s |
| Fast transfer | direct LAN ≥ 80% of an iperf3 run between the same devices (≥ 300 Mbps on Wi-Fi 6); relayed ≥ 70% of the slower link |
| Lossless | zero mismatches across the test matrix and soak runs |
| Light | initial JS ≤ 80 KB gzipped; receiver heap ≤ 150 MB for any file size |
| Smooth | no main-thread task over 50 ms more than once per 10 s while transferring |
| Private | end-to-end encrypted on every path; nothing about the files reaches the server |

## The lossless contract

**Guaranteed:** the bytes written on the receiving device equal the bytes the sending browser read. Every chunk
is authenticated and bound to its position, the final chunk is flagged inside the authenticated data, and a file
is complete only when all chunks are written and the size matches.

**Not guaranteed, and the UI or help says so:**

- Metadata beyond name and size. Browsers cannot read symlinks, permissions, extended attributes or ACLs.
  Modified time survives only inside a zip (2-second precision).
- What iOS hands over from the Photos picker (it may convert HEIC to JPEG or transcode video). The sender
  screen on iOS suggests "Choose from Files" and shows each file's size.
- A file that changes while it is being sent: that file fails cleanly and the others continue.
- On the streamed-download path (Safari, Firefox, phones) the page cannot see whether the browser finished
  writing. The done screen says "Saved to your downloads. Check it finished." It never says "Verified" there.

## Features by milestone

| Milestone | Features |
|---|---|
| M0 | Throwaway spike: measure throughput, memory, Safari/iOS downloads, TURN behaviour (testing.md 4) |
| M1 | Send files, folders and text by link or QR, open to anyone (ADR-0013, released as 1.0.0); receiver on any modern browser; direct or relayed connection; resume after drops; cancel; File System Access and streamed-download saving; zip for folders where needed; three-stage UI; full error catalog; mobile keep-awake; in-app browser handling |
| M2 | QR scanning in the browser; expiry shown in the UI; translations scaffolding. (Guest invites, "request a file", passkeys and Turnstile on guest pages were dropped with ADR-0013; read-back verification shipped in 1.0.0) |
| M3 (optional) | Typed short codes (CPace, with outside review); PWA install and Web Share Target; static UI on Cloudflare Pages with a "host offline" page |
| Cut | multiple receivers, nearby discovery, stored delivery, WebSocket data relay, channel striping |

## Non-goals and anti-goals

Non-goals: accounts, native apps, cloud storage, background transfer on phones, async delivery.

Anti-goals (failure even if the code works): an open data relay for strangers (anyone may start a transfer, but
the server never carries file data and TURN only connects the two peers of a slot, ADR-0013); a silent in-memory fallback that
crashes on big files; trusting the server with plaintext or keys; a "Verified" label that verifies nothing.

## The honest objection

Most real sharing is asynchronous, and phone browsers suspend background tabs. A stored-upload product handles
that better. BeamApp deliberately does not, because the goal is AirDrop-like speed with nothing stored on the
Mac. If async becomes important it is a separate product with its own trust model.
