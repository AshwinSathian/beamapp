# BeamApp: product definition

## What it is

BeamApp sends files from one browser to another. Neither person installs anything. The only thing that lands on
a device is the file that was sent. The service runs on the owner's Mac at `beam.ashwinsathian.com` and is used
by the owner and people the owner invites.

It is a **live** tool: both people have the page open at the same time. It does not store files for later.
The first screen says so.

## Who uses it and when

- The owner, moving files between their own devices (phone to laptop, laptop to a friend's laptop on the same
  Wi-Fi) without cables, cloud uploads or app installs.
- A friend the owner sends a link to, who receives on whatever browser they have.
- From M2: a friend the owner invites to send *to* the owner ("request a file").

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
| M1 | Owner login; send files, folders and text by link or QR; receiver on any modern browser; direct or relayed connection; resume after drops; cancel; File System Access and streamed-download saving; zip for folders where needed; three-stage UI; full error catalog; mobile keep-awake; in-app browser handling |
| M2 | Guest invites on the same subdomain; "request a file"; QR scanning in the browser; optional read-back verification; passkeys; Turnstile on guest pages (optional); expiry shown in the UI; translations scaffolding |
| M3 (optional) | Typed short codes (CPace, with outside review); PWA install and Web Share Target; static UI on Cloudflare Pages with a "host offline" page |
| Cut | multiple receivers, nearby discovery, stored delivery, WebSocket data relay, channel striping |

## Non-goals and anti-goals

Non-goals: accounts, native apps, cloud storage, background transfer on phones, async delivery.

Anti-goals (failure even if the code works): an open proxy for strangers; a silent in-memory fallback that
crashes on big files; trusting the server with plaintext or keys; a "Verified" label that verifies nothing.

## The honest objection

Most real sharing is asynchronous, and phone browsers suspend background tabs. A stored-upload product handles
that better. BeamApp deliberately does not, because the goal is AirDrop-like speed with nothing stored on the
Mac. If async becomes important it is a separate product with its own trust model.
