# Architecture decision records

| ADR | Decision |
|---|---|
| [0001](0001-browser-only-live-p2p.md) | Browser-only, live, peer-to-peer |
| [0002](0002-turn-on-demand-no-ws-relay.md) | Cloudflare TURN on demand, no WebSocket data relay |
| [0003](0003-one-ordered-channel-position-cursor.md) | One ordered channel and a position cursor |
| [0004](0004-subdomain-with-guests.md) | Run on beam.ashwinsathian.com, guests allowed |
| [0005](0005-crypto-design.md) | Handshake and encryption |
| [0006](0006-go-server-no-database.md) | Go server, no database |
| [0007](0007-links-and-qr-only.md) | Links and QR only; emoji code is a cross-check |
| [0008](0008-frontend-stack-and-design.md) | Svelte 5, no runtime libraries, dark-only design |
| [0009](0009-receiver-sinks.md) | Receiver sinks without staging |
| [0010](0010-single-params-file.md) | One parameters file for Go and TypeScript |
| [0011](0011-hosting-launchdaemon-dedicated-tunnel.md) | LaunchDaemon and a dedicated tunnel |
| [0012](0012-spec-first-contract-tests.md) | Spec first, contract tests before implementation |
| [0013](0013-open-sending.md) | Open sending: anyone can create a link, no owner login |

New decision: copy the format, next number, add a row. Changing an accepted decision needs a new ADR that
supersedes it.
