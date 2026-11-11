import type { Api } from '../net/api';
import { toErrorCode, type ErrorCode } from './errors';

// Owner session state for the app shell (frontend.md 2, screens.md 4). The passphrase passes straight through
// `signIn` to the API and is never kept. M1 has no invites screen (Q59).
export const RATE_LIMIT_WAIT_S = 60; // copy.md 7 rate_limited: Try again enabled after 60 s

export type SessionState = 'checking' | 'owner' | 'visitor';

export class OwnerFlow {
  session = $state<SessionState>('checking');
  busy = $state(false);
  /** login_failed / rate_limited are inline field errors; anything else is a full error screen. */
  loginError = $state<'login_failed' | 'rate_limited' | undefined>();
  fatal = $state<ErrorCode | undefined>();
  waitLeft = $state(0);
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly api: Api,
    private readonly onSession: (s: SessionState) => void = () => {},
  ) {}

  async check(): Promise<void> {
    try {
      this.#set((await this.api.session()) ? 'owner' : 'visitor');
    } catch (e) {
      this.fatal = toErrorCode(e);
      this.#set('visitor');
    }
  }

  async signIn(passphrase: string): Promise<boolean> {
    if (this.busy || this.waitLeft > 0) return false;
    this.busy = true;
    this.loginError = undefined;
    this.fatal = undefined;
    try {
      await this.api.login(passphrase);
      this.#set('owner');
      return true;
    } catch (e) {
      const code = toErrorCode(e);
      if (code === 'login_failed') this.loginError = code;
      else if (code === 'rate_limited') {
        this.loginError = code;
        this.#countdown();
      } else this.fatal = code;
      return false;
    } finally {
      this.busy = false;
    }
  }

  async signOut(): Promise<void> {
    try {
      await this.api.logout();
    } catch (e) {
      // 401 means the session was already gone; any other failure still leaves this tab signed out locally
      // only if the server agrees, so show it.
      const code = toErrorCode(e);
      if (code !== 'session_expired') {
        this.fatal = code;
        return;
      }
    }
    this.#set('visitor');
  }

  /** A 401 from any owner call: back to the login screen. */
  expired(): void {
    this.#set('visitor');
  }

  destroy(): void {
    clearInterval(this.#timer);
  }

  #set(s: SessionState): void {
    this.session = s;
    this.onSession(s);
  }

  #countdown(): void {
    clearInterval(this.#timer);
    this.waitLeft = RATE_LIMIT_WAIT_S;
    this.#timer = setInterval(() => {
      this.waitLeft -= 1;
      if (this.waitLeft <= 0) {
        clearInterval(this.#timer);
        this.loginError = undefined;
      }
    }, 1000);
  }
}
