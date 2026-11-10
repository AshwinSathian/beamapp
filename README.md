# BeamApp

Send files from one browser to another. No installs, no accounts for receivers, nothing stored on a server.
Direct peer-to-peer over WebRTC, end-to-end encrypted, relayed through Cloudflare TURN only when two networks
can't connect directly. Runs on the owner's Mac at `beam.ashwinsathian.com`.

Both people need the page open at the same time: BeamApp is a live tool, not a file host.

## Start here

- What and why: [docs/product.md](docs/product.md)
- How it fits together: [docs/architecture.md](docs/architecture.md)
- Contracts: [docs/spec/](docs/spec/) · Decisions: [docs/adr/](docs/adr/) · Design: [docs/design/](docs/design/)
- Build order: [docs/plan/implementation-plan.md](docs/plan/implementation-plan.md)
- Working with Claude Code: [CLAUDE.md](CLAUDE.md)

## Develop

```
make setup     # once
make dev       # http://127.0.0.1:5173, owner passphrase "correct horse battery staple"
make verify    # lint, tests, property tests, bundle size
make e2e       # two-browser end-to-end tests
```

Requires Go 1.27, Node 24, Python 3 (for scripts).

## Status

Specified, not built. Specs, design system, test vectors, contract tests and harnesses are in place; the
implementation plan is the backlog.

## Licence

MIT. Fonts are under the SIL Open Font License (see `web/src/styles/fonts.css`).
