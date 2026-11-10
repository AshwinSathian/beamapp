# ADR-0008: Svelte 5, no runtime libraries, dark-only design

Status: accepted, 2026-11-10

## Decision
Svelte 5 with runes, TypeScript strict, Vite 8. No router, state, CSS or component libraries. Runtime
dependencies limited to fonts (self-hosted, OFL), client-zip, hash-wasm, uqr and jsqr, each lazy-loaded except
fonts. Dark theme only for v1. Typography and motion follow the ChatterMeter landing page: Bricolage Grotesque
(display), Figtree (UI), JetBrains Mono (numbers and codes); ease-out and spring curves; one-shot arrival
motion. BeamApp has its own palette and identity (docs/design/).

## Rejected
React/Preact (larger or no clear gain for 6 screens), Tailwind (tokens plus scoped CSS is smaller and enforces
the design system), a light theme in v1 (doubles visual QA for no stated need).
