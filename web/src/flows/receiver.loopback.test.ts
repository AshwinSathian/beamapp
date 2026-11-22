// ReceiverDeps (real crypto worker host, real ChannelBridge, real sinks) against SenderDeps (also real): the whole
// receiver side (claim, handshake, Allow, manifest, sink choice, picker inside Save, transfer, done, read-back,
// decline, cancel, bye) with only the network faked (the claim API, a signalling relay and in-memory channels).
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000 }); // real crypto under CPU load
import { createBLAKE3 } from 'hash-wasm';
import { createWorkerHost } from '../workers/crypto.worker';
import {
  RpcPeer,
  type MainEvents,
  type MainMethods,
  type RpcPort,
  type WorkerEvents,
  type WorkerMethods,
} from '../workers/rpc';
import { FakeDirHandle, FakeFileHandle } from '../sinks/testing/fakeFs';
import type { SinkCapabilities } from '../sinks/select';
import type { PeerLike, SenderDepsEnv, SigLike } from './sender.deps';
import type { ReceiverDepsEnv, SinkEnv } from './receiver.deps';
import { initialReceiverState } from './receiver';
import { SinkError } from '../engine/errors';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

beforeAll(() => {
  (globalThis as unknown as { $state: <T>(x: T) => T }).$state = (x) => x;
});

class Port implements RpcPort {
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  peer!: Port;
  postMessage(msg: unknown) {
    const peer = this.peer;
    queueMicrotask(() => peer.onmessage?.({ data: msg }));
  }
}
function worker<S>(sinks: S) {
  const a = new Port();
  const b = new Port();
  a.peer = b;
  b.peer = a;
  createWorkerHost(b);
  return {
    rpc: new RpcPeer<MainMethods, WorkerMethods, MainEvents, WorkerEvents>(a, sinks as never),
    terminate: () => undefined,
  };
}

class FakeDc extends EventTarget {
  readyState = 'open';
  bufferedAmount = 0;
  binaryType = 'arraybuffer';
  #handler: ((e: MessageEvent) => void) | null = null;
  #early: ArrayBuffer[] = [];
  get onmessage() {
    return this.#handler;
  }
  set onmessage(h: ((e: MessageEvent) => void) | null) {
    this.#handler = h;
    if (h) for (const data of this.#early.splice(0)) queueMicrotask(() => h({ data } as MessageEvent));
  }
  onclose: (() => void) | null = null;
  onbufferedamountlow: (() => void) | null = null;
  other!: FakeDc;
  send(data: ArrayBuffer) {
    const o = this.other;
    queueMicrotask(() => {
      if (o.onmessage) o.onmessage({ data } as MessageEvent);
      else o.#early.push(data);
    });
  }
  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.onclose?.();
    this.dispatchEvent(new Event('close'));
    const o = this.other;
    if (o.readyState !== 'closed') queueMicrotask(() => o.close());
  }
}

const wait = async (cond: () => boolean, what: string) => {
  // real-time budget: the crypto worker handshake can take seconds on a loaded machine
  for (const end = Date.now() + 30_000; Date.now() < end && !cond();)
    await new Promise((r) => setTimeout(r, 10));
  if (!cond()) throw new Error(`timeout: ${what}`);
};

const pattern = (n: number, seed: number) => new Uint8Array(n).map((_, i) => (i * 7 + seed) & 255);
const blake3 = async (b: Uint8Array) => {
  const h = await createBLAKE3();
  h.init();
  h.update(b);
  return h.digest('binary');
};

interface Opts {
  files: { path: string; bytes: Uint8Array }[];
  dirs?: string[];
  caps: SinkCapabilities;
  text?: string;
  zipInstead?: boolean;
}

async function rig(o: Opts) {
  const { SenderFlow } = await import('./sender.svelte');
  const { SenderDeps } = await import('./sender.deps');
  const { ReceiverFlow } = await import('./receiver.svelte');
  const { ReceiverDeps } = await import('./receiver.deps');

  // signalling relay between the two real clients' stand-ins
  let toSender: (d: string) => void = () => undefined;
  let toReceiver: ((d: string) => void) | null = null;
  const sendQ: string[] = [];
  const recvQ: string[] = [];
  let senderPeer: (b: boolean) => void = () => undefined;
  const log: string[] = [];
  const senderSig: SigLike = {
    connect: () => Promise.resolve({ peerPresent: false }),
    send: (d) => queueMicrotask(() => (toReceiver ? toReceiver(d) : void recvQ.push(d))),
    onMessage: (cb) => ((toSender = cb), sendQ.splice(0).forEach((d) => cb(d))),
    onPeer: (cb) => (senderPeer = cb),
    onClosed: () => undefined,
    markActive: () => undefined,
    bye: (r) => log.push(`s-bye:${r}`),
  };
  const recvSig: SigLike = {
    connect: () => Promise.resolve({ peerPresent: true }),
    send: (d) => queueMicrotask(() => toSender(d)),
    onMessage: (cb) => ((toReceiver = cb), recvQ.splice(0).forEach((d) => cb(d))),
    onPeer: () => undefined,
    onClosed: () => undefined,
    markActive: () => undefined,
    bye: (r) => log.push(`r-bye:${r}`),
  };
  const sdc = new FakeDc();
  const rdc = new FakeDc();
  sdc.other = rdc;
  rdc.other = sdc;
  const mkPeer = (dc: FakeDc): PeerLike => ({
    handleSignal: () => Promise.resolve(),
    start: () => Promise.resolve(),
    channel: Promise.resolve(dc as unknown as RTCDataChannel),
    onPath: () => undefined,
    onRebuilt: () => undefined,
    onError: () => undefined,
    close: () => undefined,
  });

  const files = o.files.map((f) => new File([f.bytes as BlobPart], f.path.split('/').pop() ?? 'x'));
  const senderEnv: SenderDepsEnv = {
    api: {
      createSlot: () =>
        Promise.resolve({
          slotId: 'CQkJCQkJCQkJCQkJCQkJCQ',
          senderToken: 'TOK',
          expiresAt: '2030-01-01T00:00:00Z',
        }),
      turn: () => Promise.resolve({ iceServers: [], ttl: 1 }),
    },
    origin: 'http://x.test',
    build: 't',
    label: 'Firefox on Linux',
    webrtc: true,
    newWorker: () => worker({}),
    newSignalling: () => senderSig,
    newPeer: () => mkPeer(sdc),
    wakeLock: { acquire: () => undefined, release: () => undefined },
    randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
    selection: () => ({
      files,
      paths: o.files.map((f) => f.path),
      dirs: o.dirs ?? [],
      ...(o.text !== undefined && { text: o.text }),
    }),
    graceMs: 200,
  };
  const sflow = new SenderFlow(new SenderDeps(senderEnv));
  sflow.dispatch({
    type: 'pick',
    items: [
      ...o.files.map((f) => ({ path: f.path, kind: 'file' as const, size: f.bytes.length })),
      ...(o.dirs ?? []).map((d) => ({ path: d, kind: 'dir' as const, size: 0 })),
    ],
    ...(o.text !== undefined && { text: o.text }),
  });
  sflow.dispatch({ type: 'share' });
  await wait(() => sflow.state.phase === 'sharing', 'sharing');
  const link = sflow.state.slot?.link ?? '';
  const kBytes = Uint8Array.from(
    atob((link.split('#')[1] as string).replaceAll('-', '+').replaceAll('_', '/') + '=='),
    (c) => c.charCodeAt(0),
  );

  // ---- the receiver ----
  const picks: string[] = [];
  const downloads: { name: string; bytes: Uint8Array }[] = [];
  const streams: { filename: string; size: number | undefined; parts: Uint8Array[] }[] = [];
  const root = new FakeDirHandle('Lisbon');
  const saveHandle = new FakeFileHandle('picked.bin');
  const claims: string[] = [];
  let manifestEntries: unknown[] = [];
  let destination: unknown;
  const sinks: SinkEnv = {
    pickSaveFile: (name) => (picks.push(`file:${name}`), Promise.resolve(saveHandle)),
    pickDirectory: () => (picks.push('dir'), Promise.resolve(root)),
    openStream: (filename, size) => {
      const parts: Uint8Array[] = [];
      let next = 0;
      streams.push({ filename, size, parts });
      return Promise.resolve({
        write: (offset, data) => {
          if (offset !== next) return Promise.reject(new SinkError('bad_offset'));
          next += data.length;
          parts.push(data.slice());
          return Promise.resolve();
        },
        close: () => Promise.resolve(),
        abort: () => Promise.resolve(),
      });
    },
    download: (blob, name) => {
      void blob.arrayBuffer().then((b) => downloads.push({ name, bytes: new Uint8Array(b) }));
    },
    ios: false,
    now: () => new Date(2026, 10, 11, 9, 5),
  };
  const history = { replaceState: () => undefined, pushState: () => undefined };
  const renv: ReceiverDepsEnv = {
    api: {
      claim: (slot) => (claims.push(slot), Promise.resolve({ receiverToken: 'RTOK' })),
      turn: () => Promise.resolve({ iceServers: [], ttl: 1 }),
    },
    origin: 'http://x.test',
    build: 't',
    label: 'Chrome on Android',
    slotId: 'CQkJCQkJCQkJCQkJCQkJCQ',
    kLink: () => kBytes.slice(),
    history,
    newWorker: (s) => worker(s),
    newSignalling: () => recvSig,
    newPeer: () => mkPeer(rdc),
    wakeLock: { acquire: () => log.push('wake'), release: () => log.push('unwake') },
    caps: () => Promise.resolve(o.caps),
    sinks,
    zipInstead: () => o.zipInstead ?? false,
    onManifest: (e) => (manifestEntries = e),
    onDestination: (d) => (destination = d),
    teardownMs: 50,
  };
  const rflow = new ReceiverFlow(
    initialReceiverState({ slotId: renv.slotId, linkValid: true, inAppBrowser: false }),
    new ReceiverDeps(renv),
  );
  rflow.dispatch({ type: 'receive' });
  senderPeer(true);
  await wait(() => sflow.state.phase === 'allowPrompt', 'allowPrompt');
  await wait(() => !!rflow.state.peer?.sas, 'receiver SAS');
  expect(rflow.state.peer?.sas).toEqual(sflow.state.peer?.sas); // both ends show the same five symbols
  expect(sflow.state.peer?.label).toBe('Chrome on Android');
  expect(rflow.state.peer?.label).toBe('Firefox on Linux');
  expect(claims).toEqual([renv.slotId]);
  return {
    sflow,
    rflow,
    log,
    picks,
    downloads,
    streams,
    root,
    saveHandle,
    destination: () => destination,
    manifestEntries: () => manifestEntries,
    kBytes,
  };
}

const CAPS = { fsa: false, swStream: false, inAppBrowser: false, ios: false };

describe('receiver against a real sender', () => {
  it('blob sink: Allow, review, Save picks nothing, bytes equal, bye(done), key not kept', async () => {
    const bytes = pattern(300_000, 3);
    const r = await rig({ files: [{ path: 'a.bin', bytes }], caps: CAPS });
    r.sflow.dispatch({ type: 'allow' });
    await wait(() => r.rflow.state.phase === 'reviewing', `reviewing (${r.rflow.state.phase})`);
    expect(r.rflow.state.manifest?.sink.kind).toBe('blob');
    expect(r.rflow.state.manifest?.totalBytes).toBe(300_000);
    expect(r.rflow.state.receiverToken).toBe('RTOK');
    r.rflow.dispatch({ type: 'save', verify: false });
    await wait(
      () => r.rflow.state.phase === 'done',
      `done (${r.rflow.state.phase} ${String(r.rflow.state.error)})`,
    );
    await wait(() => r.downloads.length === 1, 'download');
    expect(r.downloads[0]?.name).toBe('a.bin');
    expect(r.downloads[0]?.bytes).toEqual(bytes);
    expect(r.rflow.state.receiverToken).toBeNull();
    await wait(() => r.log.includes('r-bye:done'), 'receiver bye');
    await wait(() => r.sflow.state.phase === 'done', 'sender done');
  });

  it('fsa-dir: the picker runs inside Save; nested files and an empty folder land byte for byte; read-back verifies', async () => {
    const a = pattern(70_000, 1);
    const b = pattern(5000, 9);
    const r = await rig({
      files: [
        { path: 'Photos/Alfama/a.jpg', bytes: a },
        { path: 'Photos/b.jpg', bytes: b },
      ],
      dirs: ['Photos/Empty'],
      caps: { ...CAPS, fsa: true },
    });
    r.sflow.dispatch({ type: 'allow' });
    await wait(() => r.rflow.state.phase === 'reviewing', 'reviewing');
    expect(r.rflow.state.manifest?.sink.kind).toBe('fsa-dir');
    expect(r.picks).toEqual([]); // nothing opens before Save
    r.rflow.dispatch({ type: 'save', verify: true });
    expect(r.picks).toEqual(['dir']); // synchronously inside the click, before any await
    await wait(
      () => r.rflow.state.phase === 'done',
      `done (${r.rflow.state.phase} ${String(r.rflow.state.error)})`,
    );
    const alfama = await (await r.root.getDirectoryHandle('Photos')).getDirectoryHandle('Alfama');
    expect(r.destination()).toEqual({ kind: 'fsa-dir', folder: 'Lisbon' });
    expect((await alfama.getFileHandle('a.jpg')).content).toEqual(a);
    expect((await (await r.root.getDirectoryHandle('Photos')).getFileHandle('b.jpg')).content).toEqual(b);
    await (await r.root.getDirectoryHandle('Photos')).getDirectoryHandle('Empty'); // the empty folder exists
    await wait(
      () => Object.keys(r.rflow.state.verified).length === 2,
      `verified (${JSON.stringify(r.rflow.state.verified)})`,
    );
    expect(Object.values(r.rflow.state.verified)).toEqual([true, true]);
    expect(await blake3(a)).toHaveLength(32);
  });

  it('sw-stream: one file streams under its own name with its size; sw-zip: a folder becomes a valid zip', async () => {
    const one = pattern(70_000, 4);
    const r1 = await rig({ files: [{ path: 'one.bin', bytes: one }], caps: { ...CAPS, swStream: true } });
    r1.sflow.dispatch({ type: 'allow' });
    await wait(() => r1.rflow.state.phase === 'reviewing', 'reviewing');
    expect(r1.rflow.state.manifest?.sink.kind).toBe('sw-stream');
    r1.rflow.dispatch({ type: 'save', verify: false });
    await wait(
      () => r1.rflow.state.phase === 'done',
      `done (${r1.rflow.state.phase} ${String(r1.rflow.state.error)})`,
    );
    expect(r1.streams[0]?.filename).toBe('one.bin');
    expect(r1.streams[0]?.size).toBe(70_000);
    expect(Buffer.concat(r1.streams[0]?.parts ?? [])).toEqual(Buffer.from(one));

    const a = pattern(3000, 1);
    const b = pattern(90_000, 2);
    const r2 = await rig({
      files: [
        { path: 'Trip/Alfama/a.jpg', bytes: a },
        { path: 'Trip/b.bin', bytes: b },
      ],
      dirs: ['Trip/Empty'],
      caps: { ...CAPS, swStream: true },
    });
    r2.sflow.dispatch({ type: 'allow' });
    await wait(() => r2.rflow.state.phase === 'reviewing', 'reviewing');
    expect(r2.rflow.state.manifest?.sink.kind).toBe('sw-zip');
    r2.rflow.dispatch({ type: 'save', verify: false });
    await wait(
      () => r2.rflow.state.phase === 'done',
      `done (${r2.rflow.state.phase} ${String(r2.rflow.state.error)})`,
    );
    expect(r2.streams[0]?.filename).toBe('BeamApp 2026-11-11 09.05.zip');
    const dir = mkdtempSync(join(tmpdir(), 'beam-zip-'));
    writeFileSync(join(dir, 't.zip'), Buffer.concat(r2.streams[0]?.parts ?? []));
    execFileSync('unzip', ['-tq', join(dir, 't.zip')]);
    const names = execFileSync('unzip', ['-Z1', join(dir, 't.zip')], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .sort();
    expect(names).toEqual(['Trip/Alfama/a.jpg', 'Trip/Empty/', 'Trip/b.bin']);
    expect(execFileSync('unzip', ['-p', join(dir, 't.zip'), 'Trip/b.bin'])).toEqual(Buffer.from(b));
  });

  it('fsa-file: Save asks for the sanitised name', async () => {
    const bytes = pattern(1234, 5);
    const r = await rig({ files: [{ path: 'My: file?.txt', bytes }], caps: { ...CAPS, fsa: true } });
    r.sflow.dispatch({ type: 'allow' });
    await wait(() => r.rflow.state.phase === 'reviewing', 'reviewing');
    expect(r.manifestEntries()).toMatchObject([{ name: 'My_ file_.txt' }]);
    r.rflow.dispatch({ type: 'save', verify: false });
    expect(r.picks).toEqual(['file:My_ file_.txt']);
    await wait(() => r.rflow.state.phase === 'done', 'done');
    expect(r.saveHandle.content).toEqual(bytes);
  });

  it('Decline: the sender is told, declined phase, bye(cancel), nothing saved', async () => {
    const r = await rig({ files: [{ path: 'a.bin', bytes: pattern(1000, 2) }], caps: CAPS });
    r.sflow.dispatch({ type: 'allow' });
    await wait(() => r.rflow.state.phase === 'reviewing', 'reviewing');
    r.rflow.dispatch({ type: 'decline' });
    expect(r.rflow.state.phase).toBe('declined');
    await wait(() => r.log.includes('r-bye:cancel'), 'bye');
    await wait(() => r.sflow.state.phase === 'failed', `sender failed (${r.sflow.state.phase})`);
    expect(r.sflow.state.error).toBe('cancelled_by_peer');
    expect(r.downloads).toEqual([]);
  });

  it('Cancel while waiting for Allow: the sender learns through the sealed cancel', async () => {
    const r = await rig({ files: [{ path: 'a.bin', bytes: pattern(100, 2) }], caps: CAPS });
    r.rflow.dispatch({ type: 'cancel' });
    expect(r.rflow.state.phase).toBe('cancelled');
    await wait(() => r.sflow.state.phase === 'failed', 'sender stopped');
    expect(r.sflow.state.error).toBe('cancelled_by_peer');
    await wait(() => r.log.includes('r-bye:cancel'), 'bye');
  });

  it('Deny: sender_declined, no data channel', async () => {
    const r = await rig({ files: [{ path: 'a.bin', bytes: pattern(100, 2) }], caps: CAPS });
    r.sflow.dispatch({ type: 'deny' });
    await wait(() => r.rflow.state.phase === 'failed', 'receiver failed');
    expect(r.rflow.state.error).toBe('sender_declined');
  });

  it('text only: manifest, note, done, never refused even with no way to save files', async () => {
    const r = await rig({ files: [], text: 'Wi-Fi: Casa Alfama', caps: { ...CAPS, inAppBrowser: false } });
    r.sflow.dispatch({ type: 'allow' });
    await wait(
      () => r.rflow.state.phase === 'done',
      `done (${r.rflow.state.phase} ${String(r.rflow.state.error)})`,
    );
    expect(r.rflow.state.text).toBe('Wi-Fi: Casa Alfama');
  });

  it('several files with no FSA and no service worker are refused before Save (too_large_for_browser)', async () => {
    const r = await rig({
      files: [
        { path: 'a.bin', bytes: pattern(10, 1) },
        { path: 'b.bin', bytes: pattern(10, 2) },
      ],
      caps: CAPS,
    });
    r.sflow.dispatch({ type: 'allow' });
    await wait(() => r.rflow.state.phase === 'failed', 'refused');
    expect(r.rflow.state.error).toBe('too_large_for_browser');
  });
});
