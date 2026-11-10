// Connected pair of fake MessagePorts. Messages are delivered asynchronously (microtask) and in order, like a real
// MessageChannel. Infrastructure: complete.
import type { PortLike } from '../swstream';

export class FakePort implements PortLike {
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  readonly posted: unknown[] = [];
  peer: FakePort | null = null;
  postMessage(msg: unknown): void {
    this.posted.push(msg);
    const peer = this.peer;
    queueMicrotask(() => peer?.onmessage?.({ data: msg }));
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
