# ADR-0010: One parameters file for Go and TypeScript

Status: accepted, 2026-11-10

## Decision
Every protocol value and limit lives in `spec/params.json`. Go embeds it (package `beamapp/spec`), TypeScript
imports it (`web/src/engine/params.ts`). Tests assert the frame arithmetic and that no key silently reads as
zero. Code never hard-codes these numbers.
