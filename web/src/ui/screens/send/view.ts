// Flow state -> BeamLine and Banner props for the sender (screens.md 1, 2 and the error table in 3). Pure.
// Copy is verbatim from docs/design/copy.md (3: beam.*, stage.*, banner.*); copy.ts does not exist yet (Q53).
import type { ErrorCode } from '../../../flows/errors';
import type { SenderState } from '../../../flows/sender';
import type { Figures } from '../../../flows/sender.session.svelte';
import { formatCount, formatProgress } from '../../format';

const NBSP = '\u00a0';
type Node = 'beam' | 'present' | 'empty' | 'error';
interface End {
  name: string;
  state: string;
  node: Node;
}
export interface BeamProps {
  from: End;
  to: End;
  track: 'rest' | 'glint' | 'fill' | 'done' | 'error';
  progress?: number;
  stage?: { text: string; tone: 'beam' | 'quiet' | 'error' };
  path?: 'direct' | 'relayed';
  announce?: string;
  valuetext?: string;
}

const plural = new Intl.PluralRules('en');

/** beam.filesReady */
export function filesReady(files: number, text: boolean): string {
  if (text) return 'Note ready';
  return plural.select(files) === 'one' ? '1 file ready' : `${formatCount(files)} files ready`;
}

/** The part of "1.10 / 1.72 GB" before the slash, with the total's unit. */
function amount(done: number, total: number): string {
  const [d, t] = formatProgress(done, total).split(' / ') as [string, string];
  return `${d}${NBSP}${t.slice(t.indexOf(NBSP) + 1)}`;
}

/** progress.valuetext / progress.valuetextPaused */
export function valuetext(f: Figures, paused: boolean): string {
  return paused
    ? `${f.percent}%, paused, reconnecting`
    : `${f.percent}%, ${formatProgress(f.doneBytes, f.totalBytes).replace(' / ', ' of ')}`;
}

// stage label, which end is shown as failed, and the state word there (screens.md 3, sender columns).
const ERR: Partial<
  Record<ErrorCode, { stage: string; end: 'from' | 'to' | 'none'; state?: string; stops?: boolean }>
> = {
  slot_not_found: { stage: 'Link problem', end: 'from', state: 'Not found' },
  slot_expired: { stage: 'Link expired', end: 'from', state: 'Link expired' },
  already_claimed: { stage: 'Link problem', end: 'from', state: 'Link already used' },
  confirm_failed: { stage: 'Not trusted', end: 'to', state: 'Can’t be trusted' },
  proto_mismatch: { stage: 'Reload needed', end: 'from', state: 'Needs a reload' },
  host_offline: { stage: 'Offline', end: 'none' },
  connect_failed: { stage: 'Not connected', end: 'to', state: 'Couldn’t reach' },
  connect_failed_relay_off: { stage: 'Not connected', end: 'to', state: 'Couldn’t reach' },
  webrtc_unavailable: { stage: 'Blocked', end: 'from', state: 'Connection blocked' },
  peer_left: { stage: 'Other device left', end: 'to', state: 'Left', stops: true },
  cancelled_by_peer: { stage: 'Stopped', end: 'to', state: 'Stopped', stops: true },
  rate_limited: { stage: 'Too many tries', end: 'none' },
  unexpected: { stage: 'Page error', end: 'from', state: 'Stopped', stops: true },
};

export interface SenderView {
  state: SenderState;
  files: number;
  figures: Figures;
  reconnecting: boolean;
}

export function beamView(v: SenderView): BeamProps {
  const s = v.state;
  const me = (state: string, node: Node = 'beam'): End => ({ name: 'This device', state, node });
  const ready = filesReady(v.files, s.text !== null);
  const idle: End = { name: 'No one yet', state: 'Share a link to connect', node: 'empty' };
  const device = s.peer?.label ?? 'Waiting for them';
  const quiet = (text: string) => ({ text, tone: 'quiet' as const });

  switch (s.phase) {
    case 'pick':
    case 'creating':
      return { from: me(v.files > 0 || s.text !== null ? ready : 'Ready'), to: idle, track: 'rest' };
    case 'sharing':
      return {
        from: me(ready),
        to: { name: 'Waiting for them', state: 'Link not opened yet', node: 'empty' },
        track: 'glint',
        stage: quiet('Waiting'),
      };
    case 'handshaking':
    case 'allowPrompt':
      return {
        from: me(ready),
        to: { name: device, state: 'Opened your link', node: 'present' },
        track: 'glint',
        stage: quiet('Waiting'),
      };
    case 'connecting':
    case 'offering':
      return {
        from: me(ready),
        to: { name: device, state: 'Allowed', node: 'present' },
        track: 'glint',
        stage: quiet('Connecting…'),
      };
    case 'sending': {
      const f = v.figures;
      const r = v.reconnecting;
      return {
        from: me(`${amount(f.doneBytes, f.totalBytes)} sent`),
        to: { name: device, state: r ? 'Reconnecting' : 'Receiving', node: 'present' },
        track: 'fill',
        progress: f.percent / 100,
        stage: r ? quiet('Reconnecting…') : { text: 'Sending', tone: 'beam' },
        ...(!r && s.path && { path: s.path }),
        announce: `${f.percent} percent sent`,
        valuetext: valuetext(f, r),
      };
    }
    case 'done':
    case 'partial': {
      const total = v.files;
      const ok = total - s.failedFiles.length;
      const partial = s.phase === 'partial';
      return {
        from: me(partial ? `Sent ${formatCount(ok)} of ${formatCount(total)}` : 'Sent'),
        to: {
          name: device,
          state: partial
            ? plural.select(ok) === 'one'
              ? 'Received 1 file'
              : `Received ${formatCount(ok)} files`
            : 'Received everything',
          node: 'beam',
        },
        track: 'done',
        stage: { text: 'Done', tone: 'beam' },
        ...(s.path && { path: s.path }),
      };
    }
    case 'failed':
    case 'cancelled': {
      const code = s.error ?? 'unexpected';
      const e = ERR[code] ?? { stage: 'Page error', end: 'from' as const, state: 'Stopped', stops: true };
      const sent =
        s.progress.totalBytes > 0 ? Math.floor((s.progress.ackedBytes * 100) / s.progress.totalBytes) : 0;
      const stage = e.stops && sent > 0 ? `Stopped at ${sent}%` : e.stage;
      const farKnown = s.peer?.label ?? 'Waiting for them';
      const from = me(ready, e.end === 'from' ? 'error' : 'beam');
      const to: End = {
        name: s.peer ? farKnown : 'No one yet',
        state: s.peer ? 'Allowed' : 'Share a link to connect',
        node: s.peer ? 'present' : 'empty',
      };
      if (e.end === 'from' && e.state) from.state = e.state;
      if (e.end === 'to' && e.state) {
        to.state = e.state;
        to.node = 'error';
        if (!s.peer) to.name = 'The other device';
      }
      return {
        from,
        to,
        track: 'error',
        progress: e.stops ? s.progress.sentBytes / Math.max(1, s.progress.totalBytes) : 0,
        stage: { text: stage, tone: 'error' },
      };
    }
  }
}

/** Banner for the current state, or null. `keepOpen` shows on phones only (Banner CSS); reconnecting on every pointer. */
export function bannerView(
  s: SenderState,
  reconnecting: boolean,
): { icon: 'screen' | 'alert'; text: string; always: boolean } | null {
  if (s.phase !== 'sending') return null;
  return reconnecting
    ? { icon: 'alert', text: 'Connection dropped. Keep both pages open.', always: true }
    : { icon: 'screen', text: 'Keep this screen open until it’s done.', always: false };
}
