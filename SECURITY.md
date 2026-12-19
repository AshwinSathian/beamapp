# Security policy

## Reporting a vulnerability

Use GitHub's private vulnerability reporting: the **Security** tab of this repository, then **Report a
vulnerability**. Please do not open a public issue for anything that could put a user's files or the hosted
instance at risk.

Include what you found, how to reproduce it, and what an attacker gains. A proof of concept against a local
`make dev` instance is the most useful form. Do not test against `beam.ashwinsathian.com` beyond what is needed
to show the issue, and never against other people's transfers.

This is a one-person project. Expect an acknowledgement within a few days and a fix or a decision as fast as
the severity calls for.

## Reporting abuse

To report misuse of the hosted instance at beam.ashwinsathian.com, email [hello@ashwinsathian.com](mailto:hello@ashwinsathian.com) with the
time and what happened. BeamApp cannot see what was sent: files are encrypted end to end and never stored.

## Scope

In scope:

- The cryptographic design and its implementation ([docs/spec/crypto.md](docs/spec/crypto.md),
  `web/src/engine/`, `web/src/workers/`).
- Anything that lets the server, the network or Cloudflare read file contents, names or keys.
- The Go server (`server/`): signalling, slot handling, rate limits, headers, TURN credential handling.
- Cross-site scripting or Content Security Policy bypasses in the web app and its service worker.

Known and accepted, so not a vulnerability on its own:

- Whoever serves the JavaScript (the host and Cloudflare, which terminates TLS) could ship malicious code.
  This is the limit of any in-browser encryption and is stated in
  [docs/spec/security.md](docs/spec/security.md) section 1.
- Anyone with an unused link can claim it. The five-emoji check is how the two people confirm they reached
  each other.
- The rate limits are per network address, so people behind one NAT share them.

The full threat model, with the control and the test for each threat, is
[docs/spec/security.md](docs/spec/security.md).
