import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { type Supervisor, superviseServer } from "../src/supervisor.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-server.mjs", import.meta.url));
const running: Supervisor[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((s) => s.stop("SIGKILL")));
});

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

async function start(mode: string, overrides: Partial<Parameters<typeof superviseServer>[0]> = {}) {
  const log = join(mkdtempSync(join(tmpdir(), "tansu-supervisor-")), "events.log");
  writeFileSync(log, "");
  const port = await freePort();
  const lines: string[] = [];
  const supervisor = superviseServer({
    command: process.execPath,
    args: [FAKE],
    env: { ...process.env, FAKE_MODE: mode, FAKE_LOG: log, FAKE_PORT: String(port) },
    readyUrl: `http://127.0.0.1:${port}/ready`,
    bootTimeoutMs: 3000,
    pollIntervalMs: 20,
    backoff: { initialMs: 50, maxMs: 200 },
    graceMs: 300,
    log: (line) => lines.push(line),
    ...overrides,
  });
  running.push(supervisor);
  const events = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
  return { supervisor, lines, events };
}

async function until(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("superviseServer", () => {
  it("starts the server and reports ready once /ready answers 200", async () => {
    const { supervisor, lines, events } = await start("ready");
    await until(() => supervisor.state === "ready");
    expect(events()).toEqual(["start"]);
    expect(lines).toContain("supervisor: server ready");
  });

  it("restarts a crashing server with exponential back-off, then settles when it becomes ready", async () => {
    const { supervisor, lines, events } = await start("crash-twice");
    await until(() => supervisor.state === "ready");
    expect(events()).toEqual(["start", "start", "start"]);
    expect(lines.filter((l) => l.includes("restarting"))).toEqual([
      "supervisor: server exited with code 1; restarting in 50 ms",
      "supervisor: server exited with code 1; restarting in 100 ms",
    ]);
  });

  it("caps the back-off", async () => {
    const { lines } = await start("crash", { backoff: { initialMs: 20, maxMs: 40 } });
    await until(() => lines.filter((l) => l.includes("restarting")).length >= 4);
    expect(lines.filter((l) => l.includes("restarting")).slice(0, 4)).toEqual([
      "supervisor: server exited with code 1; restarting in 20 ms",
      "supervisor: server exited with code 1; restarting in 40 ms",
      "supervisor: server exited with code 1; restarting in 40 ms",
      "supervisor: server exited with code 1; restarting in 40 ms",
    ]);
  });

  it("restarts a server that never becomes ready within the boot timeout", async () => {
    const { lines, events } = await start("never-ready", { bootTimeoutMs: 300 });
    await until(() => events().filter((e) => e === "start").length >= 2);
    expect(lines).toContain("supervisor: server not ready within 300 ms; stopping it");
    expect(events()[1]).toBe("SIGTERM");
  });

  it("forwards SIGINT and SIGTERM to the server and stops without restarting it", async () => {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      const { supervisor, events } = await start("ready");
      await until(() => supervisor.state === "ready");
      await supervisor.stop(signal);
      expect(supervisor.state).toBe("stopped");
      expect(events()).toEqual(["start", signal]);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(events()).toEqual(["start", signal]);
    }
  });

  it("kills a server that ignores the signal once the grace period is over", async () => {
    const { supervisor, lines, events } = await start("ignore-term");
    await until(() => supervisor.state === "ready");
    const begun = Date.now();
    await supervisor.stop("SIGTERM");
    expect(Date.now() - begun).toBeGreaterThanOrEqual(290);
    expect(events()).toEqual(["start", "SIGTERM"]);
    expect(lines).toContain("supervisor: server still running after 300 ms; killing it");
  });

  it("stops cleanly while waiting to restart", async () => {
    const { supervisor, events } = await start("crash", { backoff: { initialMs: 5000, maxMs: 5000 } });
    await until(() => supervisor.state === "backoff");
    await supervisor.stop("SIGTERM");
    expect(supervisor.state).toBe("stopped");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(events()).toEqual(["start"]);
  });

  it("treats a server that cannot be spawned as a crash", async () => {
    const { supervisor, lines } = await start("ready", { command: "/nonexistent/node-binary" });
    await until(() => supervisor.state === "backoff");
    expect(lines.some((l) => /^supervisor: server could not start: .*; restarting in 50 ms$/.test(l))).toBe(true);
  });

  it("uses a 5 s grace period by default", () => {
    const supervisor = superviseServer({
      command: process.execPath,
      args: ["-e", "setTimeout(() => {}, 60000)"],
      readyUrl: "http://127.0.0.1:9/ready",
      log: () => {},
    });
    running.push(supervisor);
    expect(supervisor.graceMs).toBe(5000);
  });
});
