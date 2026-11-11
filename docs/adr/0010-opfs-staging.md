# ADR-0010: OPFS staging for large single files without File System Access

Status: proposed, 2026-11-11. Amends ADR-0009.

## Decision
Add an `opfs-file` sink for one file of at least `sink.opfsMinBytes` on browsers without File System Access
(Safari) when an OPFS probe passes and free quota covers the file plus `sink.opfsReserveBytes`. The transfer lands
in a randomly named OPFS file via a sync access handle in a worker; a "Save file" click then hands the disk-backed
`File` to the browser. Folders and several files keep `sw-zip`. Private windows and low space fall back to
`sw-stream`. Gated by `OPFS_SINK_ENABLED`, off until a manual Safari run passes.

## Why
The service-worker stream depends on WebKit behaviour with known large-file bugs (256698, 286060). Staging
separates the network transfer from the browser download. A spike on Playwright WebKit wrote and downloaded 2 GiB
with flat memory.

## Accepted costs
Disk use about doubles during the save; plaintext sits in OPFS until cleanup (cleanup on success, abort, error,
pagehide and next start); the download needs an explicit click; the page cannot verify the browser's own copy.
