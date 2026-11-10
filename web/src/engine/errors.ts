/** A peer, frame or message broke the protocol. `code` values are listed in docs/spec/protocol.md and engine.md. */
export class ProtocolError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'ProtocolError';
  }
}

/** Key agreement or confirmation failed (crypto.md 2 and 4). */
export class HandshakeError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'HandshakeError';
  }
}

/** A path or sink operation failed (sinks.md). */
export class SinkError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'SinkError';
  }
}
