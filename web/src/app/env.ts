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

export function detectEnv(g: EnvGlobals): Env {
  throw new Error('not implemented: APP-ENV');
}

export function readGlobals(): EnvGlobals {
  throw new Error('not implemented: APP-ENV');
}
