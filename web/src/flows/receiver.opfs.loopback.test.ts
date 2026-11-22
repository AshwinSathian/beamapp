// SCR-OPFS: the OPFS staging sink end to end (rig copied from receiver.loopback.test.ts, which is protected).
// ReceiverDeps (real crypto worker host, real ChannelBridge, real sinks) against SenderDeps (also real): the whole
// receiver side (claim, handshake, Allow, manifest, sink choice, picker inside Save, transfer, done, read-back,
// decline, cancel, bye) with only the network faked (the claim API, a signalling relay and in-memory channels).
import { beforeAll, describe, expect, it, vi } from 'vitest';

// A 128 MiB threshold would make every case a real 128 MiB transfer: lower it for this file only.
vi.mock('../engine/params', async (orig) => {
  const m = await orig<typeof import('../engine/params')>();
  return { ...m, P: { ...m.P, sink: { ...m.P.sink, opfsMinBytes: 100_000 } } };
});
vi.setConfig({ testTimeout: 60_000 }); // real crypto under CPU load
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
import { OpfsFileSink, type OpfsStaged } from '../sinks/opfs';
import { opfsRig } from '../sinks/testing/opfsHarness';
import { P } from '../engine/params';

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

interface Opts {
  files: { path: string; bytes: Uint8Array }[];
  dirs?: string[];
  caps: SinkCapabilities;
  text?: string;
  zipInstead?: boolean;
  est?: { quota?: number; usage?: number };
  /** Runs right after the OPFS sink's close() resolves (before the receiver sees `done`). */
  afterClose?: () => void;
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
  const opfs = opfsRig();
  const staged: { s: OpfsStaged; name: string }[] = [];
  const est = o.est ?? { quota: 1e12, usage: 0 };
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
    openOpfs: async (size) => {
      const s = await OpfsFileSink.open({ port: opfs.port, root: opfs.dir, size, lock: opfs.lock });
      const close = s.close.bind(s);
      s.close = async () => {
        await close();
        o.afterClose?.();
      };
      return s;
    },
    estimate: () => Promise.resolve(est),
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
    onStaged: (s, name) => staged.push({ s, name }),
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
    opfs,
    staged,
    est,
    manifestEntries: () => manifestEntries,
    kBytes,
  };
}

const CAPS = { fsa: false, opfs: true, swStream: true, inAppBrowser: false, ios: false };
const BIG = P.sink.opfsMinBytes; // 100,000 here (mocked above)

describe('opfs-file through the real receiver', () => {
  it('stages a single file at the threshold, bytes equal, held until Save file, nothing picked', async () => {
    const bytes = pattern(BIG, 5);
    const r = await rig({ files: [{ path: 'my file.bin', bytes }], caps: CAPS });
    r.sflow.dispatch({ type: 'allow' });
    await wait(() => r.rflow.state.phase === 'reviewing', 'reviewing');
    expect(r.rflow.state.manifest?.sink.kind).toBe('opfs-file');
    r.rflow.dispatch({ type: 'save', verify: false });
    expect(r.picks).toEqual([]);
    await wait(
      () => r.rflow.state.phase === 'done',
      `done (${r.rflow.state.phase} ${String(r.rflow.state.error)})`,
    );
    expect(r.destination()).toEqual({ kind: 'opfs-file' });
    expect(r.staged).toHaveLength(1);
    expect(r.staged[0]?.name).toBe('my file.bin');
    const f = await r.staged[0]!.s.file();
    expect(new Uint8Array(await f.arrayBuffer())).toEqual(bytes);
    expect(r.opfs.dir.files.size).toBe(1);
    expect([...r.opfs.dir.files.keys()][0]).toMatch(/^beam-[A-Za-z0-9_-]{22}$/); // the real name never reaches OPFS
    expect(r.downloads).toEqual([]); // nothing downloaded without the Save file click
    expect(r.streams).toEqual([]);
    await r.staged[0]!.s.discard();
    expect(r.opfs.dir.files.size).toBe(0);
    expect(r.opfs.held.size).toBe(0);
  }, 60_000);

  it('below the threshold the stream sink is used', async () => {
    const r = await rig({ files: [{ path: 'small.bin', bytes: pattern(70_000, 1) }], caps: CAPS });
    r.sflow.dispatch({ type: 'allow' });
    await wait(() => r.rflow.state.phase === 'reviewing', 'reviewing');
    expect(r.rflow.state.manifest?.sink.kind).toBe('sw-stream');
  });

  it('not enough free quota falls back to sw-stream before accept', async () => {
    const r = await rig({
      files: [{ path: 'big.bin', bytes: pattern(BIG, 2) }],
      caps: CAPS,
      est: { quota: BIG + P.sink.opfsReserveBytes - 1, usage: 0 },
    });
    r.sflow.dispatch({ type: 'allow' });
    await wait(() => r.rflow.state.phase === 'reviewing', 'reviewing');
    expect(r.rflow.state.manifest?.sink.kind).toBe('sw-stream');
  });

  it('a folder keeps sw-zip', async () => {
    const r = await rig({
      files: [
        { path: 'D/a.bin', bytes: pattern(BIG, 3) },
        { path: 'D/b.bin', bytes: pattern(10, 3) },
      ],
      caps: CAPS,
    });
    r.sflow.dispatch({ type: 'allow' });
    await wait(() => r.rflow.state.phase === 'reviewing', 'reviewing');
    expect(r.rflow.state.manifest?.sink.kind).toBe('sw-zip');
  });

  it('cancel mid-transfer removes the staging file and frees the lock', async () => {
    const r = await rig({ files: [{ path: 'c.bin', bytes: pattern(8_000_000, 4) }], caps: CAPS });
    r.sflow.dispatch({ type: 'allow' });
    await wait(() => r.rflow.state.phase === 'reviewing', 'reviewing');
    r.rflow.dispatch({ type: 'save', verify: false });
    await wait(() => r.opfs.dir.files.size === 1, 'file created');
    r.rflow.dispatch({ type: 'cancel' });
    expect(r.rflow.state.phase).not.toBe('done'); // the cancel really landed mid-transfer
    await wait(() => r.opfs.dir.files.size === 0 && r.opfs.held.size === 0, 'staging removed');
    expect(r.staged).toEqual([]);
  }, 60_000);

  it('a cancel between sink close and adoption still removes the finished file and frees the lock', async () => {
    let cancel: () => void = () => undefined;
    const r = await rig({
      files: [{ path: 'd.bin', bytes: pattern(BIG, 6) }],
      caps: CAPS,
      afterClose: () => cancel(),
    });
    cancel = () => r.rflow.dispatch({ type: 'cancel' });
    r.sflow.dispatch({ type: 'allow' });
    await wait(() => r.rflow.state.phase === 'reviewing', 'reviewing');
    r.rflow.dispatch({ type: 'save', verify: false });
    await wait(() => r.rflow.state.phase === 'cancelled', 'cancelled');
    await wait(() => r.opfs.dir.files.size === 0 && r.opfs.held.size === 0, 'finished file removed');
    expect(r.staged).toEqual([]);
  }, 60_000);
});
