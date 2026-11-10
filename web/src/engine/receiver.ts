import type { KeySchedule } from './handshake';
import type { Channel, Clock, FileSink } from './io';
import type { ManifestAssembler } from './manifest';
import type { ManifestFileEntry } from './messages';

const ni = (): never => {
  throw new Error('not implemented: ENG-RECEIVER');
};

export interface ReceiverEvents {
  onManifest(m: ManifestAssembler): void;
  onText(body: string): void;
  onProgress(writtenBytes: number, totalBytes: number): void;
  onFileDone(fileIdx: number): void;
  onFileFailed(fileIdx: number, reason: string): void;
  onDone(digests?: { fileIdx: number; blake3: Uint8Array }[]): void;
  onError(e: Error): void;
}

export interface ReceiverOptions {
  ks: KeySchedule;
  clock: Clock;
  /** path: sanitised, deduplicated segments from PathAllocator. */
  openSink: (f: ManifestFileEntry, path: string[]) => Promise<FileSink>;
  events: ReceiverEvents;
}

/** engine.md section 4 to 6. */
export class ReceiverEngine {
  constructor(o: ReceiverOptions) {
    ni();
  }
  /** First channel or a reconnect (engine.md 6). ks: the key schedule of a re-run handshake. */
  attach(channel: Channel, ks?: KeySchedule): Promise<void> {
    return ni();
  }
  /** User pressed Save and the sink layer is ready. verify: ask for BLAKE3 digests (sinks.md 6). */
  accept(opts?: { verify?: boolean }): void {
    ni();
  }
  decline(): void {
    ni();
  }
  cancel(): void {
    ni();
  }
  get position(): { fileIdx: number; next: number } {
    return ni();
  }
}
