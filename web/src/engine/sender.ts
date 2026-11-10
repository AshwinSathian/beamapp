import type { KeySchedule } from './handshake';
import type { Channel, Clock, SourceFile } from './io';

const ni = (): never => {
  throw new Error('not implemented: ENG-SENDER');
};

export interface SenderEvents {
  onProgress(sentBytes: number, ackedBytes: number, totalBytes: number): void;
  onFileFailed(fileIdx: number, reason: string): void;
  onDone(): void;
  onError(e: Error): void;
}

export interface SenderOptions {
  ks: KeySchedule;
  /** files[k].fileIdx === k; manifest entry i === k for files, then dirs after them. */
  files: SourceFile[];
  /** Empty directories to recreate, relative paths. */
  dirs: string[];
  /** paths[k] is the relative path of files[k]. */
  paths: string[];
  text?: string;
  clock: Clock;
  events: SenderEvents;
}

export type SenderState = 'idle' | 'offering' | 'sending' | 'done' | 'failed' | 'cancelled';

/** engine.md section 3 and 6. */
export class SenderEngine {
  constructor(o: SenderOptions) {
    ni();
  }
  /** First channel or a reconnect: sends open, then the manifest (first time) or resume (later). */
  attach(channel: Channel): Promise<void> {
    return ni();
  }
  cancel(): void {
    ni();
  }
  get state(): SenderState {
    return ni();
  }
}
