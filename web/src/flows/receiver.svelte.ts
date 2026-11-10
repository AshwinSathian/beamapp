// Runes wrapper around receiverReducer (frontend.md 3). pickDestination runs synchronously inside dispatch so
// the File System Access picker opens within the Save click's user activation (sinks.md 2).
import { receiverReducer, type ReceiverEffect, type ReceiverEvent, type ReceiverState } from './receiver';
import { toErrorCode } from './errors';

export interface ReceiverFlowDeps {
  run(effect: ReceiverEffect, dispatch: (e: ReceiverEvent) => void): void;
}

export class ReceiverFlow {
  state: ReceiverState;
  constructor(
    initial: ReceiverState,
    private readonly deps: ReceiverFlowDeps,
  ) {
    this.state = $state(initial);
  }
  private readonly q: ReceiverEvent[] = [];
  private busy = false;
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
        for (const fx of step.effects) {
          try {
            this.deps.run(fx, this.dispatch);
          } catch (err) {
            this.q.push({ type: 'error', code: toErrorCode(err) });
          }
        }
      }
    } finally {
      this.busy = false;
    }
  };
}
