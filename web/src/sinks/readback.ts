// Read-back verification (sinks.md 6, FSA only): after a file is closed, re-read it through getFile() in
// READBACK_SLICE_BYTES slices, hash with BLAKE3 and compare with the digest the sender put in `done`.
// hash-wasm loads on first use (frontend.md 5). The comparison is constant time (CLAUDE.md rule 3).
import { b64uDecode, ctEqual } from '../engine/bytes';
import { READBACK_SLICE_BYTES, type FsaFileHandleLike } from './fsa';

/** True when the saved file's BLAKE3 equals `expectedB64u`. Any read or hash failure is a mismatch, never a pass. */
export async function readBackMatches(handle: FsaFileHandleLike, expectedB64u: string): Promise<boolean> {
  try {
    const expected = b64uDecode(expectedB64u);
    const { createBLAKE3 } = await import('hash-wasm');
    const h = await createBLAKE3();
    h.init();
    const file = await handle.getFile();
    for (let at = 0; at < file.size; at += READBACK_SLICE_BYTES) {
      h.update(new Uint8Array(await file.slice(at, at + READBACK_SLICE_BYTES).arrayBuffer()));
    }
    return ctEqual(h.digest('binary'), expected);
  } catch {
    return false;
  }
}
