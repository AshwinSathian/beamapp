# BeamApp

Send files from one browser to another, end-to-end encrypted, with nothing to install and no account.

Open [beam.ashwinsathian.com](https://beam.ashwinsathian.com), pick files, a folder or some text, and share
the one-time link or QR code. The other person opens it, checks the five emoji match, and the files go
straight from your browser to theirs.

![The BeamApp send page: "Send files straight to another device", with buttons to choose files, a folder or text, and a drop zone](docs/images/home.png)

Both pages have to stay open while the transfer runs. BeamApp moves files live, the way AirDrop does; it does
not store them for later.

## How it works

```mermaid
flowchart LR
  S[Sender tab] <-->|"WebRTC data channel<br/>AES-256-GCM frames"| R[Receiver tab]
  S -.->|"only if a direct path fails"| T[(Cloudflare TURN)]
  T -.-> R
  S <-->|"signalling, sealed"| G[beamapp server]
  R <-->|"signalling, sealed"| G
```

- The link carries a 128-bit key in its `#fragment`. Browsers never send the fragment to a server, and the
  page removes it from the address bar and history before it makes any request.
- The two browsers run an ECDH (P-256) handshake bound to that key and confirm it with five emoji. Each file
  chunk is sealed with AES-256-GCM and bound to its file, position and final flag, so a dropped, reordered or
  truncated chunk fails loudly. [docs/spec/crypto.md](docs/spec/crypto.md) is the byte-exact design; the
  test vectors in [testdata/vectors](testdata/vectors) come from an independent Go implementation.
- The server pairs the two browsers and forwards their sealed signalling. It never sees file bytes, file
  names, keys or plaintext SDP, and it keeps no database.
- When two networks cannot connect directly, the connection is relayed through Cloudflare TURN. The relay
  carries ciphertext only.
- A link works once. It expires 15 minutes after it is made if nobody opens it.

The receiver saves with the File System Access API where the browser has it (Chrome, Edge) and through a
streamed download everywhere else, so file size is limited by disk space, not memory. Transfers resume after
a dropped connection or a locked phone.

## What is guaranteed

The bytes written on the receiving device equal the bytes the sending browser read. What is not guaranteed
(modified times outside a zip, what the iOS Photos picker converts, files that change mid-send) is listed in
[docs/product.md](docs/product.md#the-lossless-contract), and the interface says it where it applies.

## Limits on the public instance

The hosted instance runs on one Mac behind a Cloudflare tunnel. To keep it usable for everyone, each network
address gets five open links at a time and ten new links a minute, and relayed connections are capped per
address per day. IPv6 addresses count per /64, and each /48 also has a shared cap. Values live in [spec/params.json](spec/params.json).

To report abuse of the hosted instance, email [hello@ashwinsathian.com](mailto:hello@ashwinsathian.com).

## Run your own

Requirements: Go 1.27, Node 24, Python 3.

```sh
make setup     # npm ci, Playwright browsers, Go modules
make dev       # server on :8792 and Vite on http://127.0.0.1:5173
make build     # web app embedded into bin/beamapp
```

A production install (LaunchDaemon, cloudflared tunnel, config file, Cloudflare TURN key) is described in
[docs/ops/hosting.md](docs/ops/hosting.md). Without a TURN key the app still works on networks that can
connect directly.

## Tests

```sh
make verify    # lint, Go and Vitest suites, property tests, bundle size
make e2e       # Playwright: two browser contexts against a real server (Chromium, Firefox)
PROJECT=webkit make e2e
```

The project was specified before it was built. The specs in [docs/spec](docs/spec), the test vectors and the
contract tests define correctness, and `make gate` fails if any of them changes without a recorded
reason (`.claude/contract-changes.json`). Start with [docs/README.md](docs/README.md) for the map of documents.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately as described in
[SECURITY.md](SECURITY.md), not in public issues.

## Licence

MIT, see [LICENSE](LICENSE). Bundled fonts are under the SIL Open Font License
([web/src/styles/fonts.css](web/src/styles/fonts.css)).
