/// <reference lib="webworker" />
// Crypto worker (architecture.md 2): hosts the key schedule and the SenderEngine or ReceiverEngine, implements
// WorkerMethods, emits WorkerEvents and calls MainMethods for sink operations. Thin wiring over engine/ and
// rpc.ts; behaviour is covered by engine tests and e2e. Task WRK-CRYPTO.
export {};
