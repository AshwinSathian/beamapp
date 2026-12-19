# ADR-0006: Go server, no database

Status: accepted, 2026-11-10

## Decision
One Go 1.27 binary, standard library plus coder/websocket, x/crypto/argon2 (removed by ADR-0013) and x/time/rate. All state in
memory (slots; sessions and invites until ADR-0013 removed them). The web build is embedded with `embed`.

## Rejected
Node (would share TS types, but the server touches almost no protocol types and Go gives a single static binary
with cheap connections and clear backpressure); a database (nothing needs to survive a restart; losing sessions
and invites on restart is acceptable and documented).
