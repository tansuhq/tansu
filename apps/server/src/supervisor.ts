import { type ChildProcess, spawn } from "node:child_process";

// The supervisor (ADR 0022): a small parent that runs the server as a child,
// waits for /ready, restarts it with capped exponential back-off, and on
// SIGTERM/SIGINT forwards the signal and kills after a grace period. It
// loads no plugin code, so a plugin that crashes the server cannot take it
// down. Every failure goes through `afterFailure`, the one place where the
// plugin-change rollback (M1-25) and safe mode (M2-09) will plug in.

export type SupervisorState = "starting" | "ready" | "backoff" | "stopping" | "stopped";

export type SupervisorOptions = {
  command: string;
  args: readonly string[];
  env?: NodeJS.ProcessEnv;
  /** The child's readiness endpoint, polled until it answers 200. */
  readyUrl: string;
  bootTimeoutMs?: number;
  pollIntervalMs?: number;
  backoff?: { initialMs: number; maxMs: number };
  /** How long a signalled child may take to exit before SIGKILL. */
  graceMs?: number;
  log: (line: string) => void;
};

export type Supervisor = {
  readonly state: SupervisorState;
  readonly graceMs: number;
  /** Forwards `signal` to the server, kills it after the grace period, and stops restarting. */
  stop(signal?: NodeJS.Signals): Promise<void>;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function superviseServer(options: SupervisorOptions): Supervisor {
  const {
    command,
    args,
    env = process.env,
    readyUrl,
    bootTimeoutMs = 60_000,
    pollIntervalMs = 250,
    backoff = { initialMs: 1000, maxMs: 30_000 },
    graceMs = 5000,
    log,
  } = options;

  let state: SupervisorState = "starting";
  let child: ChildProcess | null = null;
  let failures = 0;
  let restartTimer: NodeJS.Timeout | undefined;
  let resolveStopped: () => void = () => {};
  const stopped = new Promise<void>((resolve) => {
    resolveStopped = resolve;
  });

  // Sends `signal`, then SIGKILL if the child outlives the grace period.
  function terminate(target: ChildProcess, signal: NodeJS.Signals) {
    target.kill(signal);
    const killer = setTimeout(() => {
      log(`supervisor: server still running after ${graceMs} ms; killing it`);
      target.kill("SIGKILL");
    }, graceMs);
    target.once("exit", () => clearTimeout(killer));
  }

  // Today every failure restarts after a back-off. A pending plugin change
  // will instead count boots and roll back or enter safe mode (ADR 0022).
  function afterFailure(reason: string) {
    if (state === "stopping" || state === "stopped") return;
    const delay = Math.min(backoff.initialMs * 2 ** failures, backoff.maxMs);
    failures++;
    state = "backoff";
    log(`supervisor: ${reason}; restarting in ${delay} ms`);
    restartTimer = setTimeout(launch, delay);
  }

  async function awaitReady(target: ChildProcess) {
    const deadline = Date.now() + bootTimeoutMs;
    while (child === target && target.exitCode === null && target.signalCode === null) {
      if (Date.now() > deadline) {
        log(`supervisor: server not ready within ${bootTimeoutMs} ms; stopping it`);
        terminate(target, "SIGTERM");
        return;
      }
      const ok = await fetch(readyUrl, { signal: AbortSignal.timeout(pollIntervalMs * 4) }).then(
        (response) => response.status === 200,
        () => false,
      );
      if (ok && child === target && state === "starting") {
        state = "ready";
        failures = 0;
        log("supervisor: server ready");
        return;
      }
      await sleep(pollIntervalMs);
    }
  }

  function launch() {
    state = "starting";
    const target = spawn(command, args, { env, stdio: "inherit" });
    child = target;
    let reported = false;
    const settle = (reason: string) => {
      if (reported) return;
      reported = true;
      if (state === "stopping") {
        state = "stopped";
        resolveStopped();
      } else afterFailure(reason);
    };
    target.once("error", (error) => settle(`server could not start: ${error.message}`));
    target.once("exit", (code, signal) =>
      settle(code !== null ? `server exited with code ${code}` : `server killed by ${signal}`),
    );
    void awaitReady(target);
  }

  launch();

  return {
    get state() {
      return state;
    },
    graceMs,
    async stop(signal: NodeJS.Signals = "SIGTERM") {
      if (state === "stopped") return;
      if (state === "stopping") return stopped;
      clearTimeout(restartTimer);
      const running = child && child.exitCode === null && child.signalCode === null && child.pid !== undefined;
      if (!running || !child) {
        state = "stopped";
        resolveStopped();
        return;
      }
      state = "stopping";
      terminate(child, signal);
      return stopped;
    },
  };
}
