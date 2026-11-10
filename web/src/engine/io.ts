// IO interfaces (engine.md section 2). The app wraps RTCDataChannel, File and the sinks; tests use testing/loopback.ts.

export interface Channel {
  send(frame: Uint8Array): void;
  readonly bufferedAmount: number;
  onFrame(cb: (frame: Uint8Array) => void): void;
  /** Fired when bufferedAmount falls to transfer.sendResumeBufferedBytes or below. */
  onDrain(cb: () => void): void;
  onClose(cb: () => void): void;
  close(): void;
}

export interface SourceFile {
  readonly fileIdx: number;
  readonly fileId: Uint8Array;
  readonly size: number;
  readonly lastModified: number;
  stat(): Promise<{ size: number; lastModified: number }>;
  /** Rejects when the browser cannot read the file (NotReadableError). */
  read(offset: number, length: number): Promise<Uint8Array>;
}

export interface FileSink {
  /** Offsets arrive strictly increasing and contiguous from 0. */
  write(offset: number, data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export interface Clock {
  now(): number;
  setTimeout(cb: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
