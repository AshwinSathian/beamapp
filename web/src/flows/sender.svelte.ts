// Runes wrapper around senderReducer (frontend.md 3). Holds state, runs effects in order, owns the worker,
// SignallingClient and PeerLink for one send. Components call dispatch() and read state; nothing else.
import { initialSenderState, type SenderEffect, type SenderEvent, type SenderState } from './sender';

export interface SenderFlowDeps {
  /** Runs one effect. Synchronous effects must complete before dispatch returns. */
  run(effect: SenderEffect, dispatch: (e: SenderEvent) => void): void;
}

export class SenderFlow {
  state: SenderState = $state(initialSenderState());
  constructor(private readonly deps: SenderFlowDeps) {}
  dispatch(e: SenderEvent): void {
    throw new Error('not implemented: FLOW-SENDER');
  }
}
