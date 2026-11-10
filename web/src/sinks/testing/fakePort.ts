// Connected pair of fake MessagePorts. Messages are delivered asynchronously (microtask) and in order, like a real
// MessageChannel. Transferred ArrayBuffers are detached in the sender (byteLength becomes 0), exactly like a real
// postMessage with a transfer list, so code that reuses a transferred buffer fails in tests. Infrastructure: complete.
import type { PortLike } from '../swstream';

export class FakePort implements PortLike {
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  readonly posted: unknown[] = [];
  peer: FakePort | null = null;
  postMessage(msg: unknown, transfer: Transferable[] = []): void {
    // structuredClone with a transfer list moves the buffers into the clone and detaches the originals.
    const delivered: unknown = structuredClone(msg, { transfer });
    this.posted.push(delivered);
    const peer = this.peer;
    queueMicrotask(() => peer?.onmessage?.({ data: delivered }));
  }
}

export function portPair(): [FakePort, FakePort] {
  const a = new FakePort();
  const b = new FakePort();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

/** Lets queued microtasks and stream pulls run. */
export const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
