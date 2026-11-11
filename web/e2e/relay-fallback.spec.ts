// Review of docs/testing.md 4 gate 4 and security.md T13: the TURN relay fallback (needRelay, /api/turn, ICE restart,
// `Relayed` tag). Not testable honestly in this suite: the e2e server runs with TURN disabled (testdata/e2e/config.json,
// protected) and there is no TURN server to relay through, and two contexts on one machine always connect
// directly. A fake /api/turn answer would only prove the request is made, which net/peer.test.ts and
// net/peerlink.test.ts already prove with a fake RTCPeerConnection (nextIceAction, relay request once per side,
// port-53 filter). The real check is M0-SPIKE gate 4 (UDP blocked on one side, relay in 2.5 s). Q69.
import { test } from './fixtures';

test.fixme('TURN relay fallback: UDP blocked on one side connects through turns: on 443', () => {});
test.fixme('real NAT traversal between two networks (STUN reflexive candidates)', () => {});
