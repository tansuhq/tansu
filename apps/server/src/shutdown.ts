// Stopping the server without cutting it off: it takes no new connection,
// gives running jobs a moment, closes the database and exits. The supervisor
// kills a server that is still there after 5 seconds (supervisor.ts), so
// everything here fits in less.

/** How long the whole shutdown may take before the process exits anyway. */
export const SHUTDOWN_MS = 4000;

/**
 * Returns the one way out of the process. `steps` run in order; a step that
 * fails is logged and the next still runs. Only the first call counts: in a
 * terminal, Ctrl-C arrives both directly and through the supervisor.
 */
export function createShutdown(options: {
  steps: readonly (() => unknown)[];
  exit: (code: number) => void;
  log: (line: string) => void;
  timeoutMs?: number;
}): (code: number) => Promise<void> {
  const { steps, exit, log, timeoutMs = SHUTDOWN_MS } = options;
  let begun: Promise<void> | null = null;
  const run = async (code: number) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        log(`server: not closed after ${timeoutMs} ms; exiting`);
        resolve();
      }, timeoutMs);
    });
    const close = async () => {
      for (const step of steps) {
        try {
          await step();
        } catch (error) {
          log(`server: closing failed: ${error instanceof Error ? error.name : "Error"}`);
        }
      }
    };
    await Promise.race([close(), late]);
    clearTimeout(timer);
    exit(code);
  };
  return (code) => {
    begun ??= run(code);
    return begun;
  };
}
