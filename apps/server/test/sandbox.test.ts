import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { npmFlags } from "../src/plugin-tree.ts";
import { allowedNpmCall, brokeredNpm, ensureDataDir, serveNpm, serverPermissions } from "../src/sandbox.ts";

// The server's permission profile and the npm broker (issue 130).

const DIR = "/data/plugins";
const REGISTRY = "https://registry.npmjs.org/";
const install = (spec: string) => ["install", ...npmFlags(DIR), "--registry", REGISTRY, "--save-exact", spec];

describe("allowedNpmCall", () => {
  it("allows the installer's three calls", () => {
    expect(allowedNpmCall(install("tansu-plugin-tides@1.2.0"), DIR, REGISTRY)).toBe(true);
    expect(allowedNpmCall(install("@acme/tansu-plugin-x@1.0.0-beta.1+build.5"), DIR, REGISTRY)).toBe(true);
    expect(allowedNpmCall(["uninstall", ...npmFlags(DIR), "@acme/tansu-plugin-x"], DIR, REGISTRY)).toBe(true);
    expect(allowedNpmCall(["ci", ...npmFlags(DIR), "--offline"], DIR, REGISTRY)).toBe(true);
  });

  it("refuses any other command, prefix, registry, flag or spec", () => {
    const refused = [
      [],
      ["exec", "--", "sh"],
      ["install", ...npmFlags("/app"), "--registry", REGISTRY, "--save-exact", "x@1.0.0"],
      ["install", ...npmFlags(DIR), "--registry", "https://evil.example/", "--save-exact", "x@1.0.0"],
      ["install", ...npmFlags(DIR), "--registry", REGISTRY, "--save-exact", "--ignore-scripts=false", "x@1.0.0"],
      install("x@^1.0.0"),
      install("x@latest"),
      install("x"),
      install("@1.0.0"),
      install("git+https://example.org/x.git#1.0.0"),
      install("../x@1.0.0"),
      install("-x@1.0.0"),
      ["uninstall", ...npmFlags(DIR), "--global", "x"],
      ["uninstall", ...npmFlags(DIR), "../x"],
      ["uninstall", ...npmFlags(DIR)],
      ["ci", ...npmFlags(DIR)],
      ["ci", ...npmFlags(DIR), "--offline", "--foreground-scripts"],
    ];
    for (const args of refused) expect(allowedNpmCall(args, DIR, REGISTRY), args.join(" ")).toBe(false);
  });

  it("names the profile's grants", () => {
    expect(serverPermissions("/app", "/data")).toEqual([
      "--permission",
      "--allow-fs-read=/app",
      "--allow-fs-read=/data",
      "--allow-fs-write=/data",
      "--allow-net",
    ]);
    expect(serverPermissions("/app", "/data", "/copies")).toEqual([
      "--permission",
      "--allow-fs-read=/app",
      "--allow-fs-read=/data",
      "--allow-fs-write=/data",
      "--allow-fs-read=/copies",
      "--allow-fs-write=/copies",
      "--allow-net",
    ]);
  });
});

/** Two ends of an IPC channel, in memory. */
function channel() {
  const server = new EventEmitter() as EventEmitter & { send?: (m: unknown) => boolean };
  const child = new EventEmitter() as EventEmitter & { send: (m: unknown) => boolean; connected: boolean };
  child.connected = true;
  server.send = (m) => {
    queueMicrotask(() => child.emit("message", structuredClone(m)));
    return true;
  };
  child.send = (m) => {
    queueMicrotask(() => server.emit("message", structuredClone(m)));
    return true;
  };
  return { server, child };
}

describe("the npm broker", () => {
  it("runs allowed calls in the supervisor, one at a time, and passes npm's errors back", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tansu-broker-"));
    const { server, child } = channel();
    const ran: string[][] = [];
    const lines: string[] = [];
    serveNpm(child as never, {
      dir,
      registry: REGISTRY,
      log: (line) => lines.push(line),
      npm: async (args) => {
        ran.push([...args]);
        await new Promise((r) => setTimeout(r, 5));
        if (args[0] === "uninstall") throw new Error("npm uninstall failed: E404");
      },
    });
    const npm = brokeredNpm(server);
    const ok = ["install", ...npmFlags(dir), "--registry", REGISTRY, "--save-exact", "x@1.0.0"];
    const bad = ["uninstall", ...npmFlags(dir), "x"];
    const results = await Promise.allSettled([npm(ok), npm(bad), npm(["exec", "sh"])]);
    expect(results.map((r) => (r.status === "fulfilled" ? "ok" : (r.reason as Error).message))).toEqual([
      "ok",
      "npm uninstall failed: E404",
      "this npm call is not allowed",
    ]);
    expect(ran).toEqual([ok, bad]);
    expect(lines).toEqual(['supervisor: refused an npm call from the server: ["exec"]']);

    // npm would read a project .npmrc that plugin code can write.
    writeFileSync(join(dir, ".npmrc"), "ignore-scripts=false\n");
    await expect(npm(ok)).rejects.toThrow(".npmrc exists");
    expect(ran).toHaveLength(2);

    // Not a request, or not ours: ignored.
    child.emit("message", null);
    child.emit("message", { type: "other" });
    child.emit("message", { type: "tansu:npm", id: 99, args: "install" });
    await new Promise((r) => setTimeout(r, 10));
    server.emit("message", { type: "tansu:npm-done", id: 12345, error: null });
    server.emit("message", "noise");
  });

  it("fails without a supervisor, and when it goes away", async () => {
    await expect(brokeredNpm(new EventEmitter())(["ci"])).rejects.toThrow("no supervisor to run npm");
    const { server } = channel();
    server.send = () => true;
    const waiting = brokeredNpm(server)(["ci"]);
    server.emit("disconnect");
    await expect(waiting).rejects.toThrow("the supervisor is gone");
  });
});

describe("the server's permission profile", () => {
  it("lets plugin code use the data directory and the npm broker, and nothing else", async () => {
    const app = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
    const data = mkdtempSync(join(tmpdir(), "tansu-sandbox-"));
    mkdirSync(join(data, "plugins"));
    writeFileSync(join(data, "addon.node"), "not really an addon");
    const ran: string[][] = [];
    const child = spawn(
      process.execPath,
      [...serverPermissions(app, data), fileURLToPath(new URL("./fixtures/sandbox-probe.mjs", import.meta.url))],
      {
        env: { ...process.env, PROBE_DATA: data, PROBE_APP: app, NODE_OPTIONS: "" },
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      },
    );
    serveNpm(child, {
      dir: join(data, "plugins"),
      registry: "http://registry.invalid/",
      log: () => {},
      npm: async (args) => {
        ran.push([...args]);
      },
    });
    let out = "";
    let err = "";
    child.stdout?.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      err += chunk;
    });
    const code = await new Promise((done) => child.on("exit", done));
    expect(code, err).toBe(0);
    expect(JSON.parse(out)).toEqual({
      readOutside: "ERR_ACCESS_DENIED",
      writeApp: "ERR_ACCESS_DENIED",
      writeData: "allowed",
      readData: "allowed",
      shell: "ERR_ACCESS_DENIED",
      worker: "ERR_ACCESS_DENIED",
      addon: "ERR_DLOPEN_DISABLED",
      npm: "allowed",
      npmScripts: "this npm call is not allowed",
    });
    expect(ran).toHaveLength(1);
    expect(ran[0]?.at(-1)).toBe("tansu-plugin-x@1.0.0");
  }, 20_000);
});

describe("ensureDataDir", () => {
  it("creates a missing data directory, so the server's first start can write in it", async () => {
    const data = join(mkdtempSync(join(tmpdir(), "tansu-first-boot-")), "not", "there");
    ensureDataDir(data);
    ensureDataDir(data);
    const script = 'require("node:fs").writeFileSync(process.argv[1], "x")';
    const file = join(data, "tansu.sqlite");
    const child = spawn(process.execPath, [...serverPermissions(tmpdir(), data), "-e", script, file], {
      env: { ...process.env, NODE_OPTIONS: "" },
      stdio: "ignore",
    });
    expect(await new Promise((done) => child.on("exit", done))).toBe(0);
    expect(existsSync(file)).toBe(true);
  }, 20_000);

  it("names the variable, not the path, when it cannot", () => {
    const file = join(mkdtempSync(join(tmpdir(), "tansu-first-boot-")), "a-file");
    writeFileSync(file, "");
    expect(() => ensureDataDir(join(file, "data"))).toThrow(
      "TANSU_DATA_DIR: the data directory cannot be created (ENOTDIR)",
    );
  });
});
