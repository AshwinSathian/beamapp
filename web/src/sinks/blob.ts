// Blob sink (sinks.md 4): last resort, one file, capped. The cap is checked by the constructor, which the receiver
// runs before sending `accept` (never discovered mid-transfer).
//
//   new BlobSink({ filename, size, ios, download }): size > blobCap(ios) -> throws SinkError('too_large_for_browser').
//   write(offset, data): contiguous offsets only (SinkError('bad_offset')); keeps a copy of each part.
//   close(): builds one Blob (type application/octet-stream) from the parts, checks its size equals `size`
//     (SinkError('size_mismatch')), calls download(blob, filename) once, drops the parts.
//   abort(): drops the parts; never downloads.
//   triggerDownload(blob, filename): default `download`: object URL + <a download> click; revokes the URL after
//     OBJECT_URL_REVOKE_MS via the injected clock.
import type { Clock, FileSink } from '../engine/io';

/** Object URLs are revoked this long after the download click (frontend.md 8). */
export const OBJECT_URL_REVOKE_MS = 60_000;

export class BlobSink implements FileSink {
  constructor(o: {
    filename: string;
    size: number;
    ios: boolean;
    download: (blob: Blob, filename: string) => void;
  }) {
    throw new Error('not implemented: SINK-BLOB');
  }
  write(offset: number, data: Uint8Array): Promise<void> {
    throw new Error('not implemented: SINK-BLOB');
  }
  close(): Promise<void> {
    throw new Error('not implemented: SINK-BLOB');
  }
  abort(): Promise<void> {
    throw new Error('not implemented: SINK-BLOB');
  }
}

export function triggerDownload(blob: Blob, filename: string, clock: Clock): void {
  throw new Error('not implemented: SINK-BLOB');
}
