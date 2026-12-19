import { ERROR_CODES, type ErrorCode } from '../flows/errors';

// Error catalog copy (docs/design/copy.md 7), verbatim, keyed by ErrorCode. copy.ts does not exist yet (Q53), so the
// strings live here. `errorCopy` picks the sender/receiver variant and fills the {placeholders}; screens render
// title = headline, body = lead, primary/secondary = actions, detail = ErrorPanel (absent: notice layout).
export type Who = 's' | 'r';
export interface ErrorVars {
  app?: string;
  browser?: string;
  cap?: string;
  size?: string;
  folder?: string;
  n?: number;
}

export const ACTION_LABELS = {
  copyLink: 'Copy link',
  openInChrome: 'Open in Chrome',
  tryAgain: 'Try again',
  startOver: 'Start over',
  reload: 'Reload',
  close: 'Close',
  sendAgain: 'Send again',
  chooseFolder: 'Choose a folder',
  downloadInstead: 'Download instead',
  signIn: 'Sign in',
  downloadZip: 'Download as zip', // recv.review.zip
} as const;
export type ErrorAction = keyof typeof ACTION_LABELS;

type Text = string | Partial<Record<Who, string>> | ((v: ErrorVars) => string);
interface Entry {
  title: Text;
  body?: Text;
  primary?: ErrorAction | Partial<Record<Who, ErrorAction>>;
  secondary?: ErrorAction;
  detail?: { heading: Text; body: Text };
  /** Small line under the actions; only when `{app}` is known (in_app_browser). */
  meta?: string;
}

const plural = new Intl.PluralRules('en');
const savedFiles = (v: ErrorVars) => {
  const n = v.n ?? 0;
  if (n === 0) return 'Nothing was saved.';
  return plural.select(n) === 'one' ? '1 file was saved.' : `${n.toLocaleString('en')} files were saved.`;
};

const CONNECT_FAILED_ACTIONS = { primary: 'tryAgain', secondary: 'startOver' } as const;

const ENTRIES: Record<ErrorCode, Entry> = {
  link_invalid: {
    title: 'This link is incomplete',
    body: 'Part of it is missing, often because a chat app cut it short. Ask the sender to send it again, or to show you the QR code.',
  },
  slot_not_found: {
    title: 'This link doesn’t work',
    body: {
      // Sender: the server lost the slot, usually because it restarted (signalling 4004).
      s: 'The server lost this link, usually because it restarted. Your files are still selected; try again for a new link.',
      r: 'It may have been mistyped, or the sender started over. Ask them for a new one.',
    },
    primary: { s: 'tryAgain' },
  },
  slot_expired: {
    title: 'This link has expired',
    body: {
      s: 'A link stops working if nobody opens it within 15 minutes. Your files are still selected; try again for a new link.',
      r: 'A link stops working after 15 minutes, or when the sender closes their page. Ask them for a new one.',
    },
    primary: { s: 'tryAgain' },
  },
  already_claimed: {
    title: 'This link was already opened',
    body: 'Each link works for one device only. If that wasn’t you, tell the sender and ask for a new link.',
  },
  sender_declined: {
    title: 'The sender didn’t allow this device',
    body: 'Nothing was sent. If you were expecting files, ask them for a new link.',
  },
  confirm_failed: {
    title: 'This connection can’t be trusted',
    body: 'The link was changed on its way to this device, or it belongs to a different transfer. Nothing was sent. Start again with a fresh link.',
    primary: { s: 'startOver' },
  },
  proto_mismatch: {
    title: 'BeamApp needs a reload',
    body: 'One of the two pages is out of date. Reload this page; if the other device sees this too, ask them to reload.',
    primary: 'reload',
  },
  host_offline: {
    title: 'BeamApp can’t reach its server',
    body: 'It may be restarting. Your files are still on your device. Try again in a minute.',
    primary: 'tryAgain',
  },
  connect_failed: {
    title: 'Couldn’t connect the two devices',
    body: 'Their network blocked every route BeamApp tried, including the relay. Nothing was sent.',
    ...CONNECT_FAILED_ACTIONS,
    detail: {
      heading: 'What usually helps',
      body: {
        s: 'Ask them to switch from office or hotel Wi-Fi to mobile data, or to turn off a VPN, then try again.',
        r: 'Switch from office or hotel Wi-Fi to mobile data, or turn off a VPN, then ask the sender for a new link.',
      },
    },
  },
  connect_failed_relay_off: {
    title: 'Couldn’t connect the two devices',
    body: 'A direct connection wasn’t possible, and the relay that usually helps is switched off right now. Nothing was sent.',
    ...CONNECT_FAILED_ACTIONS,
    detail: {
      heading: 'What usually helps',
      body: {
        s: 'Put both devices on the same Wi-Fi, or try again later.',
        r: 'Put both devices on the same Wi-Fi, then ask the sender for a new link.',
      },
    },
  },
  webrtc_unavailable: {
    title: 'This browser is blocking the connection BeamApp needs',
    body: 'A setting, a work policy or a privacy extension has turned off direct connections in this browser.',
    primary: 'copyLink',
    detail: {
      heading: 'What usually helps',
      body: 'Open the link in another browser, or turn off the blocker for this site, then reload.',
    },
  },
  in_app_browser: {
    title: 'Open this link in your browser',
    body: 'The browser inside this app can’t save files. Open the link in Safari or Chrome and it will work.',
    primary: 'copyLink',
    secondary: 'openInChrome', // Android only: the screen decides
    meta: 'In {app}, tap the three dots at the top right, then Open in browser.',
  },
  too_large_for_browser: {
    title: 'This is too big for this browser',
    // The manifest arrives after the claim, so this link is used up and the sender was already told.
    body: '{browser} on this device can save up to {cap}, and this is {size}. Ask the sender for a new link and open it on a computer, or ask them to split it.',
    primary: 'close',
  },
  disk_full: {
    title: 'This device ran out of space',
    body: (v) => `${savedFiles(v)} The unfinished one was removed so you don’t keep a broken copy.`,
    primary: 'close',
    detail: {
      heading: 'About {size} more is needed',
      body: 'Free up space, or choose a folder on another drive next time. Then ask the sender for a new link to get the rest.',
    },
  },
  permission_denied: {
    title: 'BeamApp can’t save there',
    body: 'The browser didn’t allow saving to that folder.',
    primary: 'chooseFolder',
    secondary: 'downloadInstead',
  },
  folder_blocked: {
    title: 'Choose a different folder',
    body: 'Chrome doesn’t let websites save straight into {folder}. Make a new folder inside it, or pick another one.',
    primary: 'chooseFolder',
    secondary: 'downloadZip',
  },
  peer_left: {
    title: 'The other device left',
    body: {
      s: 'They closed the page or lost their connection, so sending stopped. What already arrived is safe on their side.',
      r: 'The sender closed their page or lost their connection. Finished files are saved; the unfinished one was removed.',
    },
    primary: { s: 'sendAgain', r: 'close' },
  },
  cancelled_by_peer: {
    title: { s: 'They stopped receiving', r: 'The sender stopped sending' },
    body: 'Finished files are saved on the receiving device; the unfinished one was removed.',
    primary: { s: 'sendAgain', r: 'close' },
  },
  // Row reasons only (never a full error screen): the title is the reason shown in the file list.
  file_changed: { title: 'Changed while sending' },
  file_unreadable: { title: 'Couldn’t be read' },
  write_failed: {
    title: 'This device couldn’t save a file',
    body: 'The browser stopped writing to {folder}. Finished files are saved; the unfinished one was removed.',
    primary: 'close',
  },
  rate_limited: {
    title: 'Too many tries',
    body: 'Wait a minute, then try again.',
    primary: 'tryAgain', // enabled after 60 s with a countdown: the screen's job
  },
  // Inline field error: the title is the sentence under the field.
  login_failed: { title: 'That passphrase didn’t match. Try again.' },
  session_expired: {
    title: 'You’ve been signed out',
    body: 'Sign in again to keep sending. Anything you were about to send is still selected.',
    primary: 'signIn',
  },
  unexpected: {
    title: 'This page hit a problem',
    body: 'Nothing was sent past this point. Reload the page to start again. If it keeps happening, tell the owner of this BeamApp.',
    primary: 'reload',
  },
};

export interface ErrorCopy {
  code: ErrorCode;
  title: string;
  body: string;
  primary?: { id: ErrorAction; label: string } | undefined;
  secondary?: { id: ErrorAction; label: string } | undefined;
  detail?: { heading: string; body: string } | undefined;
  meta?: string | undefined;
}

const fill = (s: string, v: ErrorVars) =>
  s.replace(/\{(\w+)\}/g, (m, k: keyof ErrorVars) => {
    if (v[k] !== undefined) return String(v[k]);
    // A raw {placeholder} must never reach the screen: log in dev (a throw would break the contract tests,
    // which omit unused vars).
    if (import.meta.env.DEV) console.error(`errorCopy: missing variable ${m}`);
    return m;
  });
const text = (t: Text | undefined, who: Who, v: ErrorVars) =>
  fill(t === undefined ? '' : typeof t === 'string' ? t : typeof t === 'function' ? t(v) : (t[who] ?? ''), v);
const action = (a: Entry['primary'], who: Who) => {
  const id = typeof a === 'string' ? a : a?.[who];
  return id ? { id, label: ACTION_LABELS[id] } : undefined;
};

export function errorCopy(code: ErrorCode, who: Who, vars: ErrorVars = {}): ErrorCopy {
  const e = ENTRIES[code];
  return {
    code,
    title: text(e.title, who, vars),
    body: text(e.body, who, vars),
    primary: action(e.primary, who),
    secondary: action(e.secondary, who),
    detail: e.detail && { heading: text(e.detail.heading, who, vars), body: text(e.detail.body, who, vars) },
    meta: e.meta && vars.app ? fill(e.meta, vars) : undefined,
  };
}

/** copy.md 7 cancelled_by_peer, sender, when the receiver declined the offer (nothing was sent). */
export const PEER_DECLINED = { title: 'They declined', body: 'Nothing was sent.' } as const;

export { ERROR_CODES };
