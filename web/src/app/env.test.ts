// Contract tests for detectEnv (APP-ENV). Rules: env.ts header, sinks.md 1.
import { describe, expect, it } from 'vitest';
import { detectEnv, type EnvGlobals } from './env';

const desktopChrome: EnvGlobals = {
  userAgent:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  platform: 'MacIntel',
  maxTouchPoints: 0,
  hasRTCPeerConnection: true,
  hasShowSaveFilePicker: true,
  hasShowDirectoryPicker: true,
  hasServiceWorker: true,
  hasWakeLock: true,
  hasShare: false,
};
const iphoneSafari: EnvGlobals = {
  ...desktopChrome,
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  platform: 'iPhone',
  maxTouchPoints: 5,
  hasShowSaveFilePicker: false,
  hasShowDirectoryPicker: false,
  hasShare: true,
};
const androidChrome: EnvGlobals = {
  ...desktopChrome,
  userAgent:
    'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36',
  platform: 'Linux armv8l',
  maxTouchPoints: 5,
  hasShare: true,
};

describe('detectEnv', () => {
  it('desktop Chrome', () => {
    expect(detectEnv(desktopChrome)).toEqual({
      ios: false,
      android: false,
      mobile: false,
      inAppBrowser: false,
      inAppName: null,
      webrtc: true,
      fsa: true,
      serviceWorker: true,
      wakeLock: true,
      share: false,
    });
  });
  it('iPhone Safari: ios, no fsa', () => {
    const e = detectEnv(iphoneSafari);
    expect([e.ios, e.mobile, e.fsa, e.inAppBrowser]).toEqual([true, true, false, false]);
  });
  it('iPadOS reporting MacIntel with touch points is ios', () => {
    expect(detectEnv({ ...desktopChrome, maxTouchPoints: 5 }).ios).toBe(true);
  });
  it('Android Chrome exposes pickers but fsa is false on mobile', () => {
    const e = detectEnv(androidChrome);
    expect([e.android, e.mobile, e.fsa]).toEqual([true, true, false]);
  });
  it('no RTCPeerConnection -> webrtc false', () => {
    expect(detectEnv({ ...desktopChrome, hasRTCPeerConnection: false }).webrtc).toBe(false);
  });
  it('no service worker -> in-app browser', () => {
    expect(detectEnv({ ...desktopChrome, hasServiceWorker: false }).inAppBrowser).toBe(true);
  });
  it.each([
    ['WhatsApp/2.24.1 iPhone', 'WhatsApp'],
    ['Instagram 300.0.0', 'Instagram'],
    ['[FBAN/FBIOS;FBAV/450.0]', 'Facebook'],
    ['Line/13.0.0', 'LINE'],
    ['Snapchat/12.0', 'Snapchat'],
    ['musical_ly_2023', 'TikTok'],
    ['MicroMessenger/8.0', 'WeChat'],
    ['Telegram-Android/10', 'Telegram'],
    ['Twitter for iPhone', 'X'],
    ['LinkedInApp/9', 'LinkedIn'],
  ])('UA %s -> in-app %s', (fragment, name) => {
    const e = detectEnv({ ...iphoneSafari, userAgent: `${iphoneSafari.userAgent} ${fragment}` });
    expect(e.inAppBrowser).toBe(true);
    expect(e.inAppName).toBe(name);
  });
  it('Android WebView "; wv)" is in-app with no name', () => {
    const e = detectEnv({
      ...androidChrome,
      userAgent: androidChrome.userAgent.replace('Pixel 9)', 'Pixel 9; wv)'),
    });
    expect(e.inAppBrowser).toBe(true);
    expect(e.inAppName).toBeNull();
  });
});
