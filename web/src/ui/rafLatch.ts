// Keeps only the latest pushed value and applies it once per animation frame (motion.md 3).
export interface RafLatch<T> {
  push(v: T): void;
  cancel(): void;
}

export function rafLatch<T>(
  apply: (v: T) => void,
  raf: (cb: () => void) => number = (cb) => requestAnimationFrame(cb),
  caf: (id: number) => void = (id) => {
    cancelAnimationFrame(id);
  },
): RafLatch<T> {
  let pending: { v: T } | null = null;
  let id = 0;
  return {
    push(v) {
      pending = { v };
      if (id) return;
      id = raf(() => {
        id = 0;
        const p = pending;
        pending = null;
        if (p) apply(p.v);
      });
    },
    cancel() {
      if (id) caf(id);
      id = 0;
      pending = null;
    },
  };
}
