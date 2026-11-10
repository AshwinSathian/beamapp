// Scriptable fetch for api.ts tests. Infrastructure: complete.
import type { FetchLike } from '../api';

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
  credentials: RequestCredentials | undefined;
}

export interface FakeReply {
  status: number;
  json?: unknown;
  /** Make fetch reject (network failure) instead of answering. */
  networkError?: boolean;
}

export class FakeFetch {
  readonly requests: RecordedRequest[] = [];
  private replies: FakeReply[] = [];

  reply(r: FakeReply): this {
    this.replies.push(r);
    return this;
  }

  readonly fetch: FetchLike = (input, init) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    this.requests.push({
      url: input,
      method: (init?.method ?? 'GET').toUpperCase(),
      headers,
      body: typeof init?.body === 'string' ? init.body : null,
      credentials: init?.credentials,
    });
    const r = this.replies.shift();
    if (!r) return Promise.reject(new Error('FakeFetch: no reply scripted'));
    if (r.networkError) return Promise.reject(new TypeError('Failed to fetch'));
    const nullBody = r.status === 204 || r.json === undefined;
    return Promise.resolve(
      new Response(nullBody ? null : JSON.stringify(r.json), {
        status: r.status,
        headers: nullBody ? {} : { 'content-type': 'application/json' },
      }),
    );
  };
}
