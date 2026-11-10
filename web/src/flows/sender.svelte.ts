// Runes wrapper around senderReducer (frontend.md 3). Holds state, runs effects in order, owns the worker,
// SignallingClient and PeerLink for one send. Components call dispatch() and read state; nothing else.
import {
  initialSenderState,
  senderReducer,
  type SenderEffect,
  type SenderEvent,
  type SenderState,
} from './sender';
import { toErrorCode } from './errors';

export interface SenderFlowDeps {
  /** Runs one effect. Synchronous effects must complete before dispatch returns; a rejected promise becomes an `error` event. */
  run(effect: SenderEffect, dispatch: (e: SenderEvent) => void): unknown;
}

export class SenderFlow {
  state: SenderState = $state(initialSenderState());
  private readonly q: SenderEvent[] = [];
  private busy = false;
  constructor(private readonly deps: SenderFlowDeps) {}
  // Run-to-completion: an event dispatched from inside an effect is queued and handled only after the current
  // step's remaining effects ran, so no effect ever runs against a newer state than the one that produced it.
  // The outermost call drains the queue, so synchronous effects still finish before it returns.
  dispatch = (e: SenderEvent): void => {
    this.q.push(e);
    if (this.busy) return;
    this.busy = true;
    try {
      for (let ev; (ev = this.q.shift());) {
        const step = senderReducer(this.state, ev);
        this.state = step.state;
        for (const fx of step.effects) {
          try {
            const r = this.deps.run(fx, this.dispatch);
            if (r instanceof Promise)
              r.catch((err: unknown) => {
                this.dispatch({ type: 'error', code: toErrorCode(err) });
              });
          } catch (err) {
            this.q.push({ type: 'error', code: toErrorCode(err) }); // later effects (wake lock, bye) still run
          }
        }
      }
    } finally {
      this.busy = false;
      this.q.length = 0; // a reducer throw must not replay stale events on the next dispatch
    }
  };
}
