// Runes wrapper around receiverReducer (frontend.md 3). pickDestination runs synchronously inside dispatch so
// the File System Access picker opens within the Save click's user activation (sinks.md 2).
import {
  initialReceiverEffects,
  receiverReducer,
  type ReceiverEffect,
  type ReceiverEvent,
  type ReceiverState,
} from './receiver';
import { toErrorCode } from './errors';

export interface ReceiverFlowDeps {
  /** Runs one effect. A returned promise that rejects becomes an `error` event. */
  run(effect: ReceiverEffect, dispatch: (e: ReceiverEvent) => void): unknown;
}

export class ReceiverFlow {
  state: ReceiverState;
  private readonly q: ReceiverEvent[] = [];
  private busy = false;
  constructor(
    initial: ReceiverState,
    private readonly deps: ReceiverFlowDeps,
  ) {
    this.state = $state(initial);
    // Mount effects (restoreLink for in_app_browser / webrtc_unavailable) run once, before rendering.
    for (const fx of initialReceiverEffects(initial)) this.#exec(fx);
  }
  #exec(fx: ReceiverEffect): void {
    const fail = (err: unknown) => {
      this.dispatch({ type: 'error', code: toErrorCode(err) });
    };
    try {
      // fail() on a rejection runs later, outside any drain, so it takes the normal dispatch path.
      const r = this.deps.run(fx, this.dispatch);
      if (r instanceof Promise) r.catch(fail);
    } catch (err) {
      this.q.push({ type: 'error', code: toErrorCode(err) });
    }
  }
  // Run-to-completion queue (see SenderFlow.dispatch). The outermost call drains it synchronously, so
  // pickDestination still runs inside the Save click (sinks.md 2).
  dispatch = (e: ReceiverEvent): void => {
    this.q.push(e);
    if (this.busy) return;
    this.busy = true;
    try {
      for (let ev; (ev = this.q.shift());) {
        const step = receiverReducer(this.state, ev);
        this.state = step.state;
        for (const fx of step.effects) this.#exec(fx);
      }
    } finally {
      this.busy = false;
      this.q.length = 0; // a reducer throw must not replay stale events on the next dispatch
    }
  };
}
