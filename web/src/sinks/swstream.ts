// Page side of the service-worker stream (sinks.md 3). One MessageChannel per stream.
//
//   open(): sendOpen({t:'open', id, filename, size}) (the caller transfers the worker's port with it), wait for
//           {t:'ready', id}, then startDownload('/_stream/' + id). Resolves once ready.
//   write(offset, data): offsets must be contiguous from 0 (else SinkError('bad_offset')). Waits until credit > 0,
//           posts {t:'chunk', id, data: <ArrayBuffer>} transferring the buffer, credit -= data.byteLength.
//           Zero copy only when `data` spans its whole buffer (byteOffset 0 and byteLength == buffer.byteLength):
//           that buffer is transferred and the caller must not touch `data` again. A view into a larger buffer is
//           copied first (data.slice()) and the copy is transferred, so the caller's buffer is never detached.
//           Credit comes only from {t:'credit', id, bytes} (absolute desiredSize: credit = bytes).
//   close(): posts {t:'end', id}; resolves on {t:'closed', id}.
//   abort(): posts {t:'error', id}; resolves at once.
//   {t:'cancelled', id} (the user cancelled the browser download): every pending and later write rejects with
//           SinkError('cancelled').
//   While open, posts {t:'ping'} every sink.swKeepAliveMs (Firefox and Safari stop idle workers); stops after
//   close, abort or cancel.
//   newStreamId(): b64u of 16 random bytes.
import type { Clock, FileSink } from '../engine/io';
import type { PageToWorker } from '../sw/streams';

export interface PortLike {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

export function newStreamId(): string {
  throw new Error('not implemented: SINK-SW');
}

export class SwStreamSink implements FileSink {
  static open(o: {
    port: PortLike;
    id: string;
    filename: string;
    size?: number;
    sendOpen: (msg: Extract<PageToWorker, { t: 'open' }>) => void;
    startDownload: (url: string) => void;
    clock?: Clock;
  }): Promise<SwStreamSink> {
    throw new Error('not implemented: SINK-SW');
  }
  write(offset: number, data: Uint8Array): Promise<void> {
    throw new Error('not implemented: SINK-SW');
  }
  close(): Promise<void> {
    throw new Error('not implemented: SINK-SW');
  }
  abort(): Promise<void> {
    throw new Error('not implemented: SINK-SW');
  }
}
