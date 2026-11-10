// Streamed zip sink (sinks.md 3, sw-zip) using client-zip's downloadZip. Store only (client-zip never
// compresses), Zip64 automatically above 4 GiB.
//
//   ZipSink.create({ out, now }) builds the archive lazily: downloadZip(entries()).body is piped into `out`
//     (a FileSink, normally an SwStreamSink named zipFilename(now)) with contiguous offsets.
//   openEntry(segments, mtime): returns a FileSink for one file; its bytes become the entry
//     segments.join('/') with lastModified = new Date(mtime ?? now). Entries are produced strictly one at a time
//     in openEntry order (the engine opens files sequentially).
//   addDir(segments): an entry named segments.join('/') + '/' (keeps empty folders).
//   finish(): ends the entry list and resolves when `out` is closed. abort(): aborts `out`.
//   A FileSink returned by openEntry rejects writes after its own abort; aborting an entry aborts the archive
//   (a zip cannot drop a half-written member), surfacing SinkError('write_failed') to later calls.
//
//   zipFilename(d): `BeamApp yyyy-mm-dd hh.mm.zip` in local time, zero-padded.
//   needsZip64Warning(totalBytes): totalBytes > sink.zip64WarnBytes.
import type { FileSink } from '../engine/io';

export function zipFilename(d: Date): string {
  throw new Error('not implemented: SINK-ZIP');
}

export function needsZip64Warning(totalBytes: number): boolean {
  throw new Error('not implemented: SINK-ZIP');
}

export class ZipSink {
  static create(o: { out: FileSink; now: Date }): ZipSink {
    throw new Error('not implemented: SINK-ZIP');
  }
  openEntry(segments: string[], mtime?: number): FileSink {
    throw new Error('not implemented: SINK-ZIP');
  }
  addDir(segments: string[]): void {
    throw new Error('not implemented: SINK-ZIP');
  }
  finish(): Promise<void> {
    throw new Error('not implemented: SINK-ZIP');
  }
  abort(): Promise<void> {
    throw new Error('not implemented: SINK-ZIP');
  }
}
