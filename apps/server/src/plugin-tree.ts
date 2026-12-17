import { execFile as nodeExecFile } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";

// The installed-plugins tree under <data>/plugins, as the install pipeline
// and the supervisor handle it (ADR 0022): npm through execFile, the
// snapshot of package.json and the lockfile, the native-code scan, and the
// pending-change marker. Nothing here imports plugin code.

/** Runs npm with these arguments, without a shell; rejects with npm's last output lines. */
export type Npm = (args: readonly string[]) => Promise<void>;

type ExecFile = (
  file: string,
  args: readonly string[],
  options: { shell: false; env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number },
  callback: (error: Error | null, stdout: string, stderr: string) => void,
) => unknown;

/** npm as a child process: `execFile`, never a shell, so no argument is ever parsed by one. */
export function npmRunner({
  command = "npm",
  env = process.env,
  timeoutMs = 300_000,
  execFile = nodeExecFile as unknown as ExecFile,
}: {
  command?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  execFile?: ExecFile;
} = {}): Npm {
  return (args) =>
    new Promise((resolve, reject) => {
      execFile(
        command,
        args,
        { shell: false, env, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
        (error, _out, err) => {
          if (!error) return resolve();
          const tail = String(err ?? "")
            .trim()
            .split("\n")
            .slice(-5)
            .join("\n");
          reject(new Error(`npm ${args[0]} failed${tail ? `: ${tail}` : ""}`));
        },
      );
    });
}

/** The flags every npm call in the pipeline carries: the prefix, no scripts, the cache on the volume. */
export const npmFlags = (dir: string): string[] => [
  "--prefix",
  dir,
  "--ignore-scripts",
  "--no-audit",
  "--no-fund",
  "--cache",
  join(dir, ".npm-cache"),
];

const TREE_FILES = ["package.json", "package-lock.json"] as const;
export const SNAPSHOT_DIR = ".previous";
export const MARKER_FILE = ".pending.json";

/** Copies package.json and the lockfile, those that exist, into `<dir>/.previous`, replacing the last snapshot. */
export function snapshotTree(dir: string): void {
  const snapshot = join(dir, SNAPSHOT_DIR);
  rmSync(snapshot, { recursive: true, force: true });
  mkdirSync(snapshot, { recursive: true });
  for (const file of TREE_FILES) if (existsSync(join(dir, file))) copyFileSync(join(dir, file), join(snapshot, file));
}

/**
 * Puts the snapshot's package.json and lockfile back (removing those it did
 * not have) and rebuilds node_modules from the lockfile with `npm ci
 * --offline`, from the cache on the volume. Without a lockfile there was no
 * installed plugin, so node_modules goes.
 */
export async function restoreTree(dir: string, npm: Npm): Promise<void> {
  const snapshot = join(dir, SNAPSHOT_DIR);
  if (!existsSync(snapshot)) throw new Error("no snapshot to restore");
  for (const file of TREE_FILES) {
    if (existsSync(join(snapshot, file))) copyFileSync(join(snapshot, file), join(dir, file));
    else rmSync(join(dir, file), { force: true });
  }
  if (existsSync(join(dir, "package-lock.json"))) await npm(["ci", ...npmFlags(dir), "--offline"]);
  else rmSync(join(dir, "node_modules"), { recursive: true, force: true });
}

/**
 * The first native-code artefact under `<dir>/node_modules`, relative to
 * `dir`: a `.node` file, a `binding.gyp`, or a package.json with `"gypfile":
 * true`. Symbolic links are not followed. Null when there is none.
 */
export function findNativeCode(dir: string): string | null {
  const walk = (current: string): string | null => {
    let entries: string[];
    try {
      entries = readdirSync(current).sort();
    } catch {
      return null;
    }
    for (const name of entries) {
      const path = join(current, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        const found = walk(path);
        if (found) return found;
        continue;
      }
      if (name.endsWith(".node") || name === "binding.gyp") return relative(dir, path);
      if (name === "package.json" && gypfile(path)) return relative(dir, path);
    }
    return null;
  };
  return walk(join(dir, "node_modules"));
}

function gypfile(path: string): boolean {
  try {
    return (JSON.parse(readFileSync(path, "utf8")) as { gypfile?: unknown }).gypfile === true;
  } catch {
    return false;
  }
}

/** The change the next boot must confirm (ADR 0022). */
export type PendingChange = {
  package: string;
  version: string;
  at: string;
  rolledBack: boolean;
  /** What changed; an install when absent. */
  action?: "install" | "uninstall";
};

export function readPendingChange(dir: string): PendingChange | null {
  try {
    const value = JSON.parse(readFileSync(join(dir, MARKER_FILE), "utf8")) as Record<string, unknown>;
    const { package: name, version, at } = value;
    if (typeof name !== "string" || typeof version !== "string" || typeof at !== "string") return null;
    return {
      package: name,
      version,
      at,
      rolledBack: value.rolledBack === true,
      ...(value.action === "uninstall" ? { action: "uninstall" as const } : {}),
    };
  } catch {
    return null;
  }
}

export function writePendingChange(dir: string, change: PendingChange): void {
  writeFileSync(join(dir, MARKER_FILE), `${JSON.stringify(change, null, 2)}\n`);
}

export function clearPendingChange(dir: string): void {
  rmSync(join(dir, MARKER_FILE), { force: true });
}

/** The supervisor's view of the pending change in `dir`: rollback restores the snapshot and marks it. */
export function pendingChangeIn(dir: string, npm: Npm) {
  return {
    read: () => readPendingChange(dir),
    rollback: async () => {
      const change = readPendingChange(dir);
      await restoreTree(dir, npm);
      if (change) writePendingChange(dir, { ...change, rolledBack: true });
    },
    clear: () => clearPendingChange(dir),
  };
}

// Safe mode's record (docs/plugin-api.md, Safe mode): written by the
// supervisor, read by the server it starts with TANSU_SAFE_MODE=1.

export const SAFE_MODE_FILE = ".safe-mode.json";

/** How many of the server's last output lines the record keeps, and how long each may be. */
export const SAFE_MODE_LOG_LINES = 50;
export const SAFE_MODE_LINE_LENGTH = 1000;

/** Why safe mode started: the plugin change the server could not boot with, and its last output. */
export type SafeModeRecord = {
  package: string;
  version: string;
  action: "install" | "uninstall";
  at: string;
  log: string[];
};

export function writeSafeModeRecord(dir: string, record: SafeModeRecord): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, SAFE_MODE_FILE), `${JSON.stringify(record, null, 2)}\n`);
}

export function readSafeModeRecord(dir: string): SafeModeRecord | null {
  try {
    const value = JSON.parse(readFileSync(join(dir, SAFE_MODE_FILE), "utf8")) as Record<string, unknown>;
    const { package: name, version, at, log } = value;
    if (typeof name !== "string" || typeof version !== "string" || typeof at !== "string") return null;
    return {
      package: name,
      version,
      action: value.action === "uninstall" ? "uninstall" : "install",
      at,
      log: Array.isArray(log) ? log.filter((line): line is string => typeof line === "string") : [],
    };
  } catch {
    return null;
  }
}

export function clearSafeModeRecord(dir: string): void {
  rmSync(join(dir, SAFE_MODE_FILE), { force: true });
}

/** The supervisor's side of the record in `dir`. */
export function safeModeIn(dir: string) {
  return {
    enter: (record: SafeModeRecord) => writeSafeModeRecord(dir, record),
    leave: () => clearSafeModeRecord(dir),
  };
}
