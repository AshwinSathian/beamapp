# Documentation map

| Document | Read when | Binding? |
|---|---|---|
| [product.md](product.md) | always first | yes |
| [architecture.md](architecture.md) | before any task | yes |
| [spec/crypto.md](spec/crypto.md) | engine, worker, vectors | yes, byte-exact |
| [spec/protocol.md](spec/protocol.md) | engine, net, server signalling | yes |
| [spec/engine.md](spec/engine.md) | engine, worker, property tests | yes, exact API |
| [spec/sinks.md](spec/sinks.md) | receiver saving, service worker, names | yes |
| [spec/server.md](spec/server.md) | Go server | yes, exact API |
| [spec/frontend.md](spec/frontend.md) | app structure, flows, routes | yes |
| [spec/security.md](spec/security.md) | anything touching input, headers, secrets | yes |
| [spec/parameters.md](spec/parameters.md) | when a number matters | values live in `spec/params.json` |
| [design/](design/) | any UI task | yes; prototype in `../design/prototype/` |
| [adr/](adr/) | before questioning a choice | accepted decisions |
| [testing.md](testing.md) | before writing or running tests; M0 gates | yes |
| [plan/implementation-plan.md](plan/implementation-plan.md) | to pick and do a task | the backlog |
| [open-questions.md](open-questions.md) | when something seems undecided | settled answers and owner actions |
| [ops/](ops/) | deploying and running on the Mac | yes |
| [release-checklist.md](release-checklist.md) | before a release | yes |

Precedence when documents disagree: `spec/params.json` and test vectors, then `spec/*`, then `design/*`, then
`architecture.md`, then the plan. A disagreement is a bug: stop and raise it.
