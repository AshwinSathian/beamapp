// Runes wrapper around receiverReducer (frontend.md 3). pickDestination runs synchronously inside dispatch so
// the File System Access picker opens within the Save click's user activation (sinks.md 2).
import { type ReceiverEffect, type ReceiverEvent, type ReceiverState } from './receiver';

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
  dispatch(e: ReceiverEvent): void {
    throw new Error('not implemented: FLOW-RECEIVER');
  }
}
