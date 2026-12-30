// Older Android WebViews support AbortController but lack AbortSignal.any,
// AbortSignal.timeout and sometimes throwIfAborted.
export function checkCancelled(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
}

export function solveDeadline(parent: AbortSignal, milliseconds: number) {
  checkCancelled(parent);
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, milliseconds);
  parent.addEventListener("abort", abort, { once: true });
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      parent.removeEventListener("abort", abort);
    },
  };
}
