// Receiver flow state -> BeamLine and Banner props (screens.md 1 and the error table in 3, receiver columns). Pure.
// Copy is verbatim from docs/design/copy.md (3: beam.*, stage.*, banner.*); copy.ts does not exist yet (Q53).
import type { ErrorCode } from '../../../flows/errors';
import type { ReceiverState } from '../../../flows/receiver';
import type { Figures } from '../../../flows/sender.session.svelte';
import { formatCount, formatProgress } from '../../format';
import type { BeamProps } from '../send/view';
import { valuetext } from '../send/view';

const NBSP = ' ';
type Node = 'beam' | 'present' | 'empty' | 'error';
interface End {
  name: string;
  state: string;
  node: Node;
}

const plural = new Intl.PluralRules('en');

/** beam.receivedAmount: "{size} received" with the total's unit. */
function received(done: number, total: number): string {
  const [d, t] = formatProgress(done, total).split(' / ') as [string, string];
  return `${d}${NBSP}${t.slice(t.indexOf(NBSP) + 1)} received`;
}

// stage label, which end is shown as failed, and the state word there (screens.md 3, receiver columns).
// `from` is the sender's end (inline-start), `to` this device.
const ERR: Partial<
  Record<ErrorCode, { stage: string; end: 'from' | 'to' | 'both' | 'none'; state?: string; stops?: boolean }>
> = {
  link_invalid: { stage: 'Link problem', end: 'from', state: 'Not found' },
  slot_not_found: { stage: 'Link problem', end: 'from', state: 'Not found' },
  slot_expired: { stage: 'Link expired', end: 'from', state: 'Link expired' },
  already_claimed: { stage: 'Link problem', end: 'from', state: 'Link already used' },
  sender_declined: { stage: 'Not allowed', end: 'to', state: 'Didn’t allow' },
  confirm_failed: { stage: 'Not trusted', end: 'from', state: 'Can’t be trusted' },
  proto_mismatch: { stage: 'Reload needed', end: 'both', state: 'Needs a reload' },
  host_offline: { stage: 'Offline', end: 'none', state: 'Server offline' },
  connect_failed: { stage: 'Not connected', end: 'from', state: 'Couldn’t reach' },
  connect_failed_relay_off: { stage: 'Not connected', end: 'from', state: 'Couldn’t reach' },
  webrtc_unavailable: { stage: 'Blocked', end: 'to', state: 'Connection blocked' },
  in_app_browser: { stage: 'Can’t save', end: 'to' },
  too_large_for_browser: { stage: 'Can’t save', end: 'to', state: 'Too big for this browser' },
  disk_full: { stage: 'Can’t save', end: 'to', state: 'Can’t save here', stops: true },
  write_failed: { stage: 'Can’t save', end: 'to', state: 'Can’t save here', stops: true },
  permission_denied: { stage: 'Can’t save', end: 'to', state: 'Can’t save here', stops: true },
  folder_blocked: { stage: 'Can’t save', end: 'to', state: 'Can’t save here', stops: true },
  peer_left: { stage: 'Other device left', end: 'from', state: 'Left', stops: true },
  cancelled_by_peer: { stage: 'Stopped', end: 'from', state: 'Stopped', stops: true },
  rate_limited: { stage: 'Too many tries', end: 'none' },
  unexpected: { stage: 'Page error', end: 'to', state: 'Stopped', stops: true },
};

export interface ReceiverView {
  state: ReceiverState;
  /** "{Browser} on {OS}" of this device. */
  label: string;
  figures: Figures;
  reconnecting: boolean;
  /** The in-app browser's name for beam.cantSave, when known. */
  appName: string | null;
}

export function beamView(v: ReceiverView): BeamProps {
  const s = v.state;
  const sender = (state: string, node: Node = 'beam'): End => ({ name: 'The sender', state, node });
  const me = (state: string, node: Node = 'present'): End => ({ name: 'This device', state, node });
  const quiet = (text: string) => ({ text, tone: 'quiet' as const });

  switch (s.phase) {
    case 'landing':
    case 'claiming':
      return { from: sender('Waiting for you'), to: me(v.label, 'empty'), track: 'rest' };
    case 'handshaking':
    case 'waitingAllow':
      return {
        from: sender('Deciding'),
        to: me(v.label),
        track: 'glint',
        stage: quiet('Waiting'),
      };
    case 'connecting':
      return {
        from: sender('Ready to send'),
        to: me(v.label),
        track: 'glint',
        stage: quiet('Connecting…'),
      };
    case 'reviewing':
    case 'choosingDestination':
      return { from: sender('Ready to send'), to: me(v.label), track: 'rest' };
    case 'declined':
    case 'cancelled':
      return { from: sender('Stopped'), to: me(v.label), track: 'rest' }; // 'Ready to send' would read wrong after this
    case 'receiving': {
      const f = v.figures;
      const r = v.reconnecting;
      return {
        from: sender('Sending'),
        to: me(r ? 'Reconnecting' : received(f.doneBytes, f.totalBytes)),
        track: 'fill',
        progress: f.percent / 100,
        stage: r ? quiet('Reconnecting…') : { text: 'Receiving', tone: 'beam' },
        ...(!r && s.path && { path: s.path }),
        announce: `${f.percent} percent received`,
        valuetext: valuetext(f, r),
      };
    }
    case 'done':
      return {
        from: sender('Sent'),
        to: me(v.label, 'beam'),
        track: 'done',
        stage: { text: 'Done', tone: 'beam' },
        ...(s.path && { path: s.path }),
      };
    case 'failed': {
      const code = s.error ?? 'unexpected';
      const e = ERR[code] ?? { stage: 'Page error', end: 'to' as const, state: 'Stopped', stops: true };
      const total = s.progress.totalBytes;
      const pct = total > 0 ? Math.floor((s.progress.writtenBytes * 100) / total) : 0;
      const stage = e.stops && pct > 0 ? `Stopped at ${pct}%` : e.stage;
      const claimed = s.peer !== null;
      const from = sender(claimed ? (s.manifest ? 'Ready to send' : 'Deciding') : 'Waiting for you');
      const to = me(v.label, claimed || code === 'slot_expired' ? 'present' : 'empty'); // screens.md 3: expired still shows this device
      const mark = (end: End, state: string | undefined) => {
        end.node = 'error';
        if (state) end.state = state;
      };
      if (e.end === 'from' || e.end === 'both') mark(from, e.state);
      if (e.end === 'to' || e.end === 'both') {
        mark(
          to,
          code === 'in_app_browser'
            ? v.appName
              ? `${v.appName} can’t save files`
              : 'Can’t save here'
            : e.state,
        );
      }
      if (e.end === 'none' && e.state) to.state = e.state; // the server, not a device, failed
      // A stopped transfer keeps the other end's last good word (screens.md 3 "Sender-end state").
      if (e.stops && pct > 0 && e.end === 'to') from.state = 'Stopped';
      return {
        from,
        to,
        track: code === 'in_app_browser' ? 'rest' : 'error',
        progress: e.stops ? (total > 0 ? s.progress.writtenBytes / total : 0) : 0,
        stage: { text: stage, tone: 'error' },
      };
    }
  }
}

/** Banner for the current state, or null. `keepOpen` shows on phones only (Banner CSS); reconnecting on every pointer. */
export function bannerView(
  s: ReceiverState,
  reconnecting: boolean,
): { icon: 'screen' | 'alert'; text: string; always: boolean } | null {
  if (s.phase !== 'receiving') return null;
  return reconnecting
    ? { icon: 'alert', text: 'Connection dropped. Keep both pages open.', always: true }
    : { icon: 'screen', text: 'Keep this screen open until it’s done.', always: false };
}

/** recv.review.title */
export function reviewTitle(files: number, size: string): string {
  return plural.select(files) === 'one' ? `1 file, ${size}` : `${formatCount(files)} files, ${size}`;
}
