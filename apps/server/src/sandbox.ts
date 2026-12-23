import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { type Npm, npmFlags } from "./plugin-tree.ts";

// The server under Node's permission model (issue 130, report in issue 129):
// the supervisor spawns it with read access to the app and the data
// directory, write access to the data directory, both to the second folder
// for backups when there is one (ADR 0032), and the network, and nothing else: no child processes, no native addons, no worker threads.
// Plugin code runs in the server, so it gets the same profile. npm, which
// the install pipeline needs, runs in the supervisor instead: the server
// asks for it over the IPC channel, and the supervisor runs only the exact
// calls the pipeline makes.

/** The flags the server process runs with. */
export function serverPermissions(appDir: string, dataDir: string, copyDir: string | null = null): string[] {
  return [
    "--permission",
    `--allow-fs-read=${appDir}`,
    `--allow-fs-read=${dataDir}`,
    `--allow-fs-write=${dataDir}`,
    ...(copyDir ? [`--allow-fs-read=${copyDir}`, `--allow-fs-write=${copyDir}`] : []),
    "--allow-net",
  ];
}

/**
 * Creates the data directory before the server starts. Node grants access to
 * what is inside a directory only if the directory is there when the process
 * starts, so the server cannot create its own.
 */
export function ensureDataDir(dataDir: string): void {
  try {
    mkdirSync(dataDir, { recursive: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
    throw new Error(`TANSU_DATA_DIR: the data directory cannot be created (${code})`);
  }
}

export type NpmRequest = { type: "tansu:npm"; id: number; args: string[] };
export type NpmReply = { type: "tansu:npm-done"; id: number; error: string | null };

// npm's rules for a registry package name (core's isRegistryName), and an
// exact version: what the installer passes as `name@version`.
const NAME = /^(?:@[a-z0-9~][a-z0-9-._~]*\/)?[a-z0-9~][a-z0-9-._~]*$/;
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const isName = (name: string) => name.length <= 214 && NAME.test(name);

function isSpec(spec: string): boolean {
  const at = spec.lastIndexOf("@");
  return at > 0 && isName(spec.slice(0, at)) && EXACT.test(spec.slice(at + 1));
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Whether `args` is one of the three npm calls the install pipeline makes
 * on `dir`: install one exact registry version from `registry`, uninstall
 * one package, or the offline `ci` of a rollback. Every other call is
 * refused, so the server can never choose npm's prefix, registry, scripts
 * or command.
 */
export function allowedNpmCall(args: readonly string[], dir: string, registry: string): boolean {
  const flags = npmFlags(dir);
  const [command, ...rest] = args;
  if (command === "install") {
    const spec = rest.at(-1) ?? "";
    return same(rest.slice(0, -1), [...flags, "--registry", registry, "--save-exact"]) && isSpec(spec);
  }
  if (command === "uninstall") return same(rest.slice(0, -1), flags) && isName(rest.at(-1) ?? "");
  if (command === "ci") return same(rest, [...flags, "--offline"]);
  return false;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The supervisor's side: answers the server's npm requests on `child`'s IPC
 * channel, one at a time, running the allowed ones with `npm`. A project
 * `.npmrc` in `dir`, which plugin code could write, makes every call fail:
 * npm would read it.
 */
export function serveNpm(
  child: Pick<ChildProcess, "on" | "send" | "connected">,
  options: { dir: string; registry: string; npm: Npm; log: (line: string) => void },
): void {
  let queue = Promise.resolve();
  child.on("message", (raw: unknown) => {
    const request = raw as Partial<NpmRequest> | null;
    if (request?.type !== "tansu:npm" || typeof request.id !== "number") return;
    const { id } = request;
    const args = Array.isArray(request.args) ? request.args.filter((arg) => typeof arg === "string") : [];
    const answer = (error: string | null) => {
      if (child.connected) child.send({ type: "tansu:npm-done", id, error } satisfies NpmReply);
    };
    queue = queue.then(async () => {
      if (!allowedNpmCall(args, options.dir, options.registry) || args.length !== request.args?.length) {
        options.log(`supervisor: refused an npm call from the server: ${JSON.stringify(args.slice(0, 1))}`);
        return answer("this npm call is not allowed");
      }
      if (existsSync(join(options.dir, ".npmrc")))
        return answer(`${join(options.dir, ".npmrc")} exists; remove it, npm must not read it`);
      try {
        await options.npm(args);
        answer(null);
      } catch (error) {
        answer(message(error));
      }
    });
  });
}

type Channel = {
  send?: (message: unknown) => boolean;
  on(event: "message", listener: (message: unknown) => void): unknown;
  on(event: "disconnect", listener: () => void): unknown;
};

/** The server's side: npm through the supervisor, with the same contract as `npmRunner`. */
export function brokeredNpm(channel: Channel = process as unknown as Channel): Npm {
  let next = 0;
  const pending = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();
  let listening = false;
  const listen = () => {
    if (listening) return;
    listening = true;
    channel.on("message", (raw) => {
      const reply = raw as Partial<NpmReply> | null;
      if (reply?.type !== "tansu:npm-done" || typeof reply.id !== "number") return;
      const waiter = pending.get(reply.id);
      if (!waiter) return;
      pending.delete(reply.id);
      if (reply.error) waiter.reject(new Error(reply.error));
      else waiter.resolve();
    });
    channel.on("disconnect", () => {
      for (const waiter of pending.values()) waiter.reject(new Error("the supervisor is gone"));
      pending.clear();
    });
  };
  return (args) =>
    new Promise<void>((resolve, reject) => {
      if (!channel.send) return reject(new Error("no supervisor to run npm"));
      listen();
      const id = ++next;
      pending.set(id, { resolve, reject });
      channel.send({ type: "tansu:npm", id, args: [...args] } satisfies NpmRequest);
    });
}
