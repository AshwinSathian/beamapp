# ADR-0004: Run on beam.ashwinsathian.com, guests allowed

Status: accepted, 2026-11-10 (supersedes the v2 plan's "separate domain before guests"); amended by ADR-0013 (open sending)

## Context
The owner does not want usage blocked on buying a dedicated domain. Sibling apps (yt., booklet.) share the
registrable domain, so they are same-site: SameSite cookies do not stop cross-subdomain requests, and a
reputation hit can spread.

## Decision
Run at `beam.ashwinsathian.com`, including guest invites. Mandatory controls (security.md 3): `__Host-` cookie,
exact Origin check plus `Sec-Fetch-Site: same-origin` on every state-changing request and on `/ws`, no CORS,
`frame-ancestors 'none'`, no stable download URLs. The hostname exists only in `config.origin`.

## Migration trigger
Any Safe Browsing warning, any abuse report (ADR-0013: sending is open, so not only guests), or any compromise of a sibling app: move to a
dedicated domain (config change plus a tunnel ingress rule).
