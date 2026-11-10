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
import { SinkError } from '../engine/errors';
import type { Clock, FileSink } from '../engine/io';
import { P } from '../engine/params';

/** Object URLs are revoked this long after the download click (frontend.md 8). */
export const OBJECT_URL_REVOKE_MS = 60_000;

export class BlobSink implements FileSink {
  private parts: Uint8Array[] | null = [];
  private next = 0;
  private readonly filename: string;
  private readonly size: number;
  private readonly download: (blob: Blob, filename: string) => void;

  constructor(o: {
    filename: string;
    size: number;
    ios: boolean;
    download: (blob: Blob, filename: string) => void;
  }) {
    const cap = o.ios ? P.sink.blobMaxBytesIOS : P.sink.blobMaxBytesDesktop;
    if (o.size > cap) throw new SinkError('too_large_for_browser');
    this.filename = o.filename;
    this.size = o.size;
    this.download = o.download;
  }

  write(offset: number, data: Uint8Array): Promise<void> {
    return new Promise((resolve) => {
      if (!this.parts) throw new SinkError('closed');
      if (offset !== this.next) throw new SinkError('bad_offset');
      this.parts.push(data.slice()); // the caller may reuse its buffer
      this.next += data.length;
      resolve();
    });
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      const parts = this.parts;
      if (!parts) throw new SinkError('closed');
      this.parts = null;
      if (this.next !== this.size) throw new SinkError('size_mismatch');
      this.download(new Blob(parts as BlobPart[], { type: 'application/octet-stream' }), this.filename);
      resolve();
    });
  }

  abort(): Promise<void> {
    this.parts = null;
    return Promise.resolve();
  }
}

export function triggerDownload(blob: Blob, filename: string, clock: Clock): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  try {
    a.click();
  } finally {
    clock.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, OBJECT_URL_REVOKE_MS);
  }
}
