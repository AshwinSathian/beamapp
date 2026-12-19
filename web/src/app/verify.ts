/**
 * Read-back verification (sinks.md 6) hashes with BLAKE3 from hash-wasm, which is WebAssembly. security.md 4's
 * script-src allows WebAssembly compilation ('wasm-unsafe-eval', owner decision D7; it does not allow eval or
 * new Function), so the option is offered. Set this to false to hide it again if the CSP ever drops that source.
 */
export const VERIFY_AFTER_SAVING = true;
