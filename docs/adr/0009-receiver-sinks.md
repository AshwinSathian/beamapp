# ADR-0009: Receiver sinks without staging

Status: accepted, 2026-11-10. Amended by ADR-0010 (OPFS staging for single files on Safari).

## Decision
File System Access (Chromium desktop) first, then a service-worker streamed download (Safari, Firefox, phones),
streamed zip for folders without File System Access, and a capped Blob download as last resort. In-app browsers
are refused. Never stage in OPFS, never buffer silently. Details: docs/spec/sinks.md.

## Rejected
OPFS staging (doubles disk use, leaves leftovers, contradicts "only the file lands"), unlimited Blob fallback
(crashes on large files, which is what AlterSend's web client does).
