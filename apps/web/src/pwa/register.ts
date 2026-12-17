/** The part of ServiceWorkerContainer the shell uses. */
export type WorkerContainer = { register(url: string, options: { scope: string }): Promise<unknown> };

/**
 * Registers the shell's service worker in a production build. The dev
 * server has no sw.js, and a browser without service workers, or one that
 * refuses this origin, still runs the shell: it only opens slower.
 */
export function registerShellWorker(
  container: WorkerContainer | undefined,
  production: boolean,
): Promise<unknown> | null {
  if (!production || !container) return null;
  return container.register("/sw.js", { scope: "/" }).catch(() => null);
}
