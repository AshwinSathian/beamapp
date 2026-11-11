// Sink choice (sinks.md 1). chooseSink is pure; detectCapabilities reads the environment.
import type { Clock } from '../engine/io';
import type { Env } from '../app/env';
import { P } from '../engine/params';

/** Default detectCapabilities timeout for the service-worker ping (frontend.md 8). */
export const SW_PING_TIMEOUT_MS = 1000;

export type SinkKind = 'fsa-file' | 'fsa-dir' | 'opfs-file' | 'sw-stream' | 'sw-zip' | 'blob' | 'refuse';
export type RefuseReason = 'in_app_browser' | 'too_large_for_browser';

export interface SinkCapabilities {
  fsa: boolean;
  /** OPFS staging usable (sinks.md 1b). Optional so existing callers that omit it mean false. */
  opfs?: boolean;
  swStream: boolean;
  inAppBrowser: boolean;
  ios: boolean;
}

export interface ManifestShape {
  fileCount: number;
  hasDirs: boolean;
  totalBytes: number;
  maxFileBytes: number;
}

/**
 * sinks.md 1, first match wins:
 *   inAppBrowser                          -> refuse(in_app_browser)
 *   fsa, one file, no dirs                -> fsa-file
 *   fsa                                   -> fsa-dir
 *   opfs, one file, no dirs, maxFileBytes >= sink.opfsMinBytes
 *                                         -> opfs-file
 *   swStream, one file, no dirs           -> sw-stream
 *   swStream                              -> sw-zip
 *   one file, no dirs, maxFileBytes <= cap (sink.blobMaxBytesIOS on iOS, sink.blobMaxBytesDesktop elsewhere)
 *                                         -> blob
 *   otherwise                             -> refuse(too_large_for_browser)
 * (The blob sink takes one file at a time; several files without fsa or a service worker cannot be saved as a
 * set, so they fall through to refuse.)
 */
export function chooseSink(c: SinkCapabilities, m: ManifestShape): { kind: SinkKind; reason?: RefuseReason } {
  if (c.inAppBrowser) return { kind: 'refuse', reason: 'in_app_browser' };
  const single = m.fileCount === 1 && !m.hasDirs;
  if (c.fsa) return { kind: single ? 'fsa-file' : 'fsa-dir' };
  if (c.opfs && single && m.maxFileBytes >= P.sink.opfsMinBytes) return { kind: 'opfs-file' };
  if (c.swStream) return { kind: single ? 'sw-stream' : 'sw-zip' };
  if (single && m.maxFileBytes <= blobCap(c.ios)) return { kind: 'blob' };
  return { kind: 'refuse', reason: 'too_large_for_browser' };
}

/**
 * sinks.md 1: free quota must cover the file plus sink.opfsReserveBytes. Unknown quota or usage means no
 * (the caller then falls back to the next sink).
 */
export function opfsFits(est: { quota?: number; usage?: number } | undefined, size: number): boolean {
  if (est?.quota === undefined || est.usage === undefined) return false;
  return est.quota - est.usage >= size + P.sink.opfsReserveBytes;
}

/** The blob cap for this device class. */
export function blobCap(ios: boolean): number {
  return ios ? P.sink.blobMaxBytesIOS : P.sink.blobMaxBytesDesktop;
}

/**
 * fsa and inAppBrowser and ios from `env`; swStream = a controlling service worker exists AND `pingWorker()`
 * resolves true within timeoutMs (default SW_PING_TIMEOUT_MS; a rejection or timeout means false).
 * `downloadsSupported === false` (no `download` attribute on anchors, a feature test env.ts does not carry)
 * also counts as an in-app browser (sinks.md 1).
 */
export async function detectCapabilities(d: {
  env: Env;
  hasController: boolean;
  pingWorker: () => Promise<boolean>;
  timeoutMs?: number;
  /** Defaults to a real clock; the timeout uses clock.setTimeout. */
  clock?: Clock;
  downloadsSupported?: boolean;
  /** OPFS_SINK_ENABLED or the localStorage opt-in (frontend.md 8). Default false. */
  opfsEnabled?: boolean;
  /** Worker round trip that creates, writes, flushes, closes and removes a random OPFS file. */
  probeOpfs?: () => Promise<boolean>;
}): Promise<SinkCapabilities> {
  const clock: Clock = d.clock ?? {
    now: () => Date.now(),
    setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
    clearTimeout: (h) => {
      globalThis.clearTimeout(h as ReturnType<typeof setTimeout>);
    },
  };
  let swStream = false;
  if (d.hasController) {
    let timer: unknown;
    const timeout = new Promise<boolean>((res) => {
      timer = clock.setTimeout(() => {
        res(false);
      }, d.timeoutMs ?? SW_PING_TIMEOUT_MS);
    });
    try {
      swStream = await Promise.race([d.pingWorker().catch(() => false), timeout]);
    } finally {
      clock.clearTimeout(timer);
    }
  }
  const inAppBrowser = d.env.inAppBrowser || d.downloadsSupported === false;
  let opfs = false;
  if (d.opfsEnabled === true && !inAppBrowser && !d.env.fsa && d.probeOpfs) {
    opfs = await d.probeOpfs().catch(() => false); // a throwing probe (private window, no OPFS) means false
  }
  // `opfs` is present only when true, so the SINK-SELECT contract shape (no opfs key) still holds.
  return { fsa: d.env.fsa, ...(opfs ? { opfs } : {}), swStream, inAppBrowser, ios: d.env.ios };
}
