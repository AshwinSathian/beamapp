/**
 * Read-back verification (sinks.md 6) hashes with BLAKE3 from hash-wasm, which is WebAssembly. security.md 4's
 * script-src has no 'wasm-unsafe-eval', so the browser refuses to compile it, here and on the sender's page: Verify
 * would fail mid-transfer and a feature test would itself raise a CSP violation. The option stays hidden until the
 * owner decides to allow it (docs/open-questions.md Q66); flip this once script-src allows WebAssembly.
 */
export const VERIFY_AFTER_SAVING = false;
