/** Small async primitives shared by the agent loop and the voice pipeline. */

/** Raised when a wait is cut short by an abort signal. */
export class AbortedError extends Error {
  constructor(message = 'Aborted') {
    super(message);
    this.name = 'AbortedError';
  }
}

/**
 * Sleeps for [ms], rejecting with [AbortedError] as soon as [signal] aborts.
 *
 * The agent must react to a Stop within a few hundred milliseconds even while waiting for
 * an app to settle, so no wait in Awaaz is uninterruptible.
 */
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new AbortedError());
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort(): void {
      clearTimeout(timer);
      reject(new AbortedError());
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** True when [error] is an abort rather than a real failure. */
export function isAborted(error: unknown): boolean {
  return (
    error instanceof AbortedError ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

/** Monotonic-ish elapsed milliseconds helper. */
export function since(startMs: number): number {
  return Date.now() - startMs;
}
