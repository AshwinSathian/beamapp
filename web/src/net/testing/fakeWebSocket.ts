// Scriptable WebSocket for signalling tests. Infrastructure: complete.
// Each `new FakeWebSocket(url)` registers itself in `FakeWebSocket.all`; tests drive the server side with
// serverOpen(), serverSend() and serverClose().
import type { WebSocketLike } from '../signalling';

export class FakeWebSocket implements WebSocketLike {
  static all: FakeWebSocket[] = [];
  static reset(): void {
    FakeWebSocket.all = [];
  }
  static get last(): FakeWebSocket {
    const ws = FakeWebSocket.all.at(-1);
    if (!ws) throw new Error('no socket opened');
    return ws;
  }

  readyState = 0;
  readonly sent: string[] = [];
  closedByClient: { code: number | undefined; reason: string | undefined } | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.all.push(this);
  }

  send(data: string): void {
    if (this.readyState !== 1) throw new Error('FakeWebSocket: send while not open');
    this.sent.push(data);
  }
  close(code?: number, reason?: string): void {
    if (this.readyState === 3) return;
    this.closedByClient = { code, reason };
    this.readyState = 3;
    this.onclose?.({ code: code ?? 1005, reason: reason ?? '' });
  }

  /** Parsed JSON of everything the client sent. */
  get sentJson(): Record<string, unknown>[] {
    return this.sent.map((s) => JSON.parse(s) as Record<string, unknown>);
  }
  serverOpen(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  serverSend(msg: object): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  serverClose(code: number, reason = ''): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}
