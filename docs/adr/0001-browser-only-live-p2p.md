# ADR-0001: Browser-only, live, peer-to-peer transfer

Status: accepted, 2026-11-10

## Context
The owner wants AlterSend-like transfers with no installs on either side, hosted on their own Mac, with nothing
but the transferred file landing on devices.

## Decision
Both sender and receiver are browser tabs. Files move over a WebRTC data channel directly between them, end to
end encrypted. The tool is live only: both tabs must be open at once.

## Rejected
- Stored uploads (tus with short retention): handles async and phone backgrounding, but stores file content on
  the Mac, makes the Mac's uplink the bottleneck, and turns the owner into a file host. The strongest argument
  against BeamApp; recorded in product.md.
- Native or Electron apps: violate "no installs".
- Hyperswarm/libp2p in the browser: still needs a relay to reach browsers, which is AlterSend's weakness.

## Consequences
Phones must keep the page open. The first screen says "Both of you need this page open".
