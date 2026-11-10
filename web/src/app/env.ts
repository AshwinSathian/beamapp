// Environment detection shared by the UI and sinks (frontend.md 1, sinks.md 1). detectEnv is pure over an
// EnvGlobals snapshot; readGlobals() takes the snapshot from the real browser.
//
//   ios        /iPad|iPhone|iPod/ in UA, or platform 'MacIntel' with maxTouchPoints > 1 (iPadOS)
//   android    /Android/ in UA
//   mobile     ios || android
//   inAppBrowser  no serviceWorker support, OR UA matches IN_APP_UA (WhatsApp, Instagram, FBAN/FBAV (Facebook),
//              Messenger (FB_IAB/FBAN/MESSENGER), Line/, Snapchat, TikTok (musical_ly|BytedanceWebview|TikTok),
//              MicroMessenger (WeChat), Telegram, Twitter, LinkedInApp) OR Android WebView '; wv)'
//   inAppName  display name of the matched app for copy ("WhatsApp", "Instagram", "Facebook", "Messenger", "LINE",
//              "Snapchat", "TikTok", "WeChat", "Telegram", "X", "LinkedIn"), null if unknown or not in-app
//   webrtc     RTCPeerConnection exists
//   fsa        showSaveFilePicker and showDirectoryPicker exist and not mobile
//   serviceWorker, wakeLock, share: the API exists
export interface EnvGlobals {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
  hasRTCPeerConnection: boolean;
  hasShowSaveFilePicker: boolean;
  hasShowDirectoryPicker: boolean;
  hasServiceWorker: boolean;
  hasWakeLock: boolean;
  hasShare: boolean;
}

export interface Env {
  ios: boolean;
  android: boolean;
  mobile: boolean;
  inAppBrowser: boolean;
  inAppName: string | null;
  webrtc: boolean;
  fsa: boolean;
  serviceWorker: boolean;
  wakeLock: boolean;
  share: boolean;
}

// First match wins; Messenger and Instagram precede Facebook because their UAs also carry FBAN/FBAV.
const IN_APP_UA: readonly [RegExp, string][] = [
  [/MicroMessenger/i, 'WeChat'],
  [/WhatsApp/i, 'WhatsApp'],
  [/Instagram/i, 'Instagram'],
  [/Messenger|FB_IAB\/MESSENGER/i, 'Messenger'],
  [/FBAN|FBAV/, 'Facebook'],
  [/Line\//, 'LINE'],
  [/Snapchat/i, 'Snapchat'],
  [/musical_ly|BytedanceWebview|TikTok/i, 'TikTok'],
  [/Telegram/i, 'Telegram'],
  [/Twitter/i, 'X'],
  [/LinkedInApp/i, 'LinkedIn'],
];

export function detectEnv(g: EnvGlobals): Env {
  const ua = g.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua) || (g.platform === 'MacIntel' && g.maxTouchPoints > 1);
  const android = /Android/.test(ua);
  const mobile = ios || android;
  const inAppName = IN_APP_UA.find(([re]) => re.test(ua))?.[1] ?? null;
  return {
    ios,
    android,
    mobile,
    inAppBrowser: !g.hasServiceWorker || inAppName !== null || /; wv\)/.test(ua),
    inAppName,
    webrtc: g.hasRTCPeerConnection,
    fsa: g.hasShowSaveFilePicker && g.hasShowDirectoryPicker && !mobile,
    serviceWorker: g.hasServiceWorker,
    wakeLock: g.hasWakeLock,
    share: g.hasShare,
  };
}

export function readGlobals(): EnvGlobals {
  const w = globalThis as unknown as Record<string, unknown>;
  const n = globalThis.navigator;
  return {
    userAgent: n.userAgent,
    platform: n.platform,
    maxTouchPoints: n.maxTouchPoints,
    hasRTCPeerConnection: typeof w.RTCPeerConnection === 'function',
    hasShowSaveFilePicker: typeof w.showSaveFilePicker === 'function',
    hasShowDirectoryPicker: typeof w.showDirectoryPicker === 'function',
    hasServiceWorker: 'serviceWorker' in n,
    hasWakeLock: 'wakeLock' in n,
    hasShare: typeof n.share === 'function',
  };
}
