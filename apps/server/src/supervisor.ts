import { type ChildProcess, spawn } from "node:child_process";
import { SAFE_MODE_LINE_LENGTH, SAFE_MODE_LOG_LINES, type SafeModeRecord } from "./plugin-tree.ts";

// The supervisor (ADR 0022): a small parent that runs the server as a child,
// waits for /ready, restarts it with capped exponential back-off, and on
// SIGTERM/SIGINT forwards the signal and kills after a grace period. It
// loads no plugin code, so a plugin that crashes the server cannot take it
// down. Every failure goes through `afterFailure`, where the plugin-change
// rollback and safe mode live.

/** The exit code with which the server asks to be started again at once, after a plugin change. */
export const RESTART_EXIT_CODE = 75;

/** The pending plugin change, as the supervisor sees it (ADR 0022). */
export type PluginChange = {
  /** The pending change, or null; `rolledBack` once the previous plugins were restored. */
  read(): { package: string; version: string; rolledBack: boolean; action?: "install" | "uninstall" } | null;
  /** Restores the snapshot taken before the change and marks the change rolled back. */
  rollback(): Promise<void>;
  /** Forgets the change: the server reached /ready with it. */
  clear(): void;
};

/** Where safe mode's record goes (docs/plugin-api.md, Safe mode). */
export type SafeModeStore = {
  /** Records the change the server could not boot with, and the server's last output lines. */
  enter(record: SafeModeRecord): void;
  /** Forgets the record: the server asked for a normal restart. */
  leave(): void;
};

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
  /** Where a pending plugin change is read and rolled back; none means no rollback. */
  pluginChange?: PluginChange;
  /**
   * Safe mode: when the boot after a rollback fails too, the record goes
   * here and the server starts with TANSU_SAFE_MODE=1 until it asks for a
   * restart. None means the supervisor keeps backing off.
   */
  safeMode?: SafeModeStore;
  /** Called with each server process once spawned, as the npm broker's place to listen on its IPC channel. */
  onChild?: (child: ChildProcess) => void;
  /** Where the server's output goes; the supervisor's own stdout and stderr by default. */
  forward?: (stream: "stdout" | "stderr", chunk: Buffer) => void;
  now?: () => Date;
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
    pluginChange,
    safeMode,
    onChild,
    forward = (stream, chunk) => process[stream].write(chunk),
    now = () => new Date(),
    log,
  } = options;

  let state: SupervisorState = "starting";
  let child: ChildProcess | null = null;
  let failures = 0;
  // Failed boots in a row since the last plugin change.
  let changeFailures = 0;
  let restartTimer: NodeJS.Timeout | undefined;
  // Whether the server runs in safe mode, until it asks for a restart.
  let safe = false;
  // The server's last output lines, across launches.
  const kept: string[] = [];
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

  // A failure restarts after a back-off. With a plugin change pending, the
  // second failed boot in a row restores the previous plugins first (ADR
  // 0022); if the server still fails, it keeps backing off until safe mode.
  function afterFailure(reason: string) {
    if (state === "stopping" || state === "stopped") return;
    const change = pluginChange?.read();
    if (safeMode && change?.rolledBack && !safe) {
      safe = true;
      log(`supervisor: ${reason} after the rollback too; starting in safe mode`);
      safeMode.enter({
        package: change.package,
        version: change.version,
        action: change.action ?? "install",
        at: now().toISOString(),
        log: kept.slice(-SAFE_MODE_LOG_LINES),
      });
      launch();
      return;
    }
    if (pluginChange && change && !change.rolledBack && ++changeFailures >= 2) {
      changeFailures = 0;
      state = "backoff";
      log(`supervisor: ${reason}; restoring the plugins from before ${change.package}@${change.version}`);
      pluginChange.rollback().then(
        () => {
          log("supervisor: previous plugins restored");
          if (state === "backoff") launch();
        },
        (error: unknown) => {
          log(
            `supervisor: restoring the previous plugins failed: ${error instanceof Error ? error.message : String(error)}`,
          );
          if (state === "backoff") restartTimer = setTimeout(launch, backoff.maxMs);
        },
      );
      return;
    }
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
        changeFailures = 0;
        log("supervisor: server ready");
        if (pluginChange?.read()) {
          pluginChange.clear();
          log(safe ? "supervisor: server ready in safe mode" : "supervisor: plugin change confirmed");
        }
        return;
      }
      await sleep(pollIntervalMs);
    }
  }

  function launch() {
    state = "starting";
    const target = spawn(command, args, {
      env: safe ? { ...env, TANSU_SAFE_MODE: "1" } : env,
      stdio: ["inherit", "pipe", "pipe", "ipc"],
    });
    child = target;
    onChild?.(target);
    for (const stream of ["stdout", "stderr"] as const) {
      let partial = "";
      target[stream]?.on("data", (chunk: Buffer) => {
        forward(stream, chunk);
        const lines = (partial + chunk.toString("utf8")).split("\n");
        partial = (lines.pop() ?? "").slice(0, SAFE_MODE_LINE_LENGTH);
        for (const line of lines) if (line.trim()) kept.push(line.slice(0, SAFE_MODE_LINE_LENGTH));
        kept.splice(0, Math.max(0, kept.length - SAFE_MODE_LOG_LINES));
      });
    }
    let reported = false;
    const settle = (reason: string) => {
      if (reported) return;
      reported = true;
      if (state === "stopping") {
        state = "stopped";
        resolveStopped();
      } else if (target.exitCode === RESTART_EXIT_CODE) {
        log("supervisor: server asked for a restart");
        failures = 0;
        changeFailures = 0;
        if (safe) {
          safe = false;
          safeMode?.leave();
          log("supervisor: leaving safe mode");
        }
        launch();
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
