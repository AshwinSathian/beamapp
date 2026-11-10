// Sink choice (sinks.md 1). chooseSink is pure; detectCapabilities reads the environment.
import type { Clock } from '../engine/io';
import type { Env } from '../app/env';

/** Default detectCapabilities timeout for the service-worker ping (frontend.md 8). */
export const SW_PING_TIMEOUT_MS = 1000;

export type SinkKind = 'fsa-file' | 'fsa-dir' | 'sw-stream' | 'sw-zip' | 'blob' | 'refuse';
export type RefuseReason = 'in_app_browser' | 'too_large_for_browser';

export interface SinkCapabilities {
  fsa: boolean;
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
 *   swStream, one file, no dirs           -> sw-stream
 *   swStream                              -> sw-zip
 *   one file, no dirs, maxFileBytes <= cap (sink.blobMaxBytesIOS on iOS, sink.blobMaxBytesDesktop elsewhere)
 *                                         -> blob
 *   otherwise                             -> refuse(too_large_for_browser)
 * (The blob sink takes one file at a time; several files without fsa or a service worker cannot be saved as a
 * set, so they fall through to refuse.)
 */
export function chooseSink(c: SinkCapabilities, m: ManifestShape): { kind: SinkKind; reason?: RefuseReason } {
  throw new Error('not implemented: SINK-SELECT');
}

/** The blob cap for this device class. */
export function blobCap(ios: boolean): number {
  throw new Error('not implemented: SINK-SELECT');
}

/**
 * fsa and inAppBrowser and ios from `env`; swStream = a controlling service worker exists AND `pingWorker()`
 * resolves true within timeoutMs (default SW_PING_TIMEOUT_MS; a rejection or timeout means false).
 */
export function detectCapabilities(d: {
  env: Env;
  hasController: boolean;
  pingWorker: () => Promise<boolean>;
  timeoutMs?: number;
  /** Defaults to a real clock; the timeout uses clock.setTimeout. */
  clock?: Clock;
}): Promise<SinkCapabilities> {
  throw new Error('not implemented: SINK-SELECT');
}
