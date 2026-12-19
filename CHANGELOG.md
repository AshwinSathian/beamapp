# Changelog

All notable changes to BeamApp. Versions follow [Semantic Versioning](https://semver.org/); the wire protocol
has its own version in [spec/params.json](spec/params.json) (`protocol.version`).

## 1.0.1 (2026-12-19)

### Fixed

- A sender who closes the page before anyone opens the link now frees it at once. In 1.0.0 the server closed a
  slot only after both sides said goodbye, so an unopened link kept one of the address's five places until it
  expired (15 minutes).

## 1.0.0 (2026-12-19)

First public release.

### Sending is open to everyone

Anyone who opens the site can send; there is no sign-in, owner account or invite. Slot creation is limited
per network address (five open links, ten new links a minute) and relayed connections have a per-address
daily cap, so one visitor cannot use up the relay for everyone. IPv6 addresses are counted per /64, and each
/48 has a shared cap on open links and relay credentials. A sender who closes the page frees its link at once.
Login, sessions, invites and the `beamapp passwd` command are removed; config files that still hold
`ownerHash` load as before. See [ADR-0013](docs/adr/0013-open-sending.md).

### Features

- Send files, folders and text by a one-time link or QR code. The receiver needs only a modern browser.
- End-to-end encryption on every path: ECDH P-256 bound to a 128-bit key in the link fragment, AES-256-GCM
  frames bound to file and position, five-emoji confirmation.
- Direct WebRTC connection, with Cloudflare TURN relay only when a direct path fails.
- Resume after a dropped connection or a locked phone; cancel from either side.
- Saving through the File System Access API or a streamed download, with zip for folders where the browser
  cannot write a folder. Memory use does not grow with file size.
- Read-back verification (BLAKE3) of files saved through the File System Access API.
- Screens for in-app browsers, unsupported browsers, every error in the catalogue, mobile keep-awake.
- WCAG 2.2 AA: keyboard paths, accessible names, visible focus, reduced motion.
