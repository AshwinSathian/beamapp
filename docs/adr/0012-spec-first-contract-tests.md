# ADR-0012: Spec first, contract tests before implementation

Status: accepted, 2026-11-10

## Decision
Design, specs, test vectors, contract tests and harnesses are written first (by Opus). Implementation follows the
plan task by task (by Sonnet), turning named tests green without weakening any. Specs win over code; a
disagreement stops work and is raised. The reference crypto implementation (tools/vectors) is independent of
the product code and cross-checked with Python and OpenSSL.
