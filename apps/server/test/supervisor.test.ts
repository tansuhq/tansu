import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { SAFE_MODE_LOG_LINES } from "../src/plugin-tree.ts";
import { type PluginChange, RESTART_EXIT_CODE, type Supervisor, superviseServer } from "../src/supervisor.ts";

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

type Options = Partial<Parameters<typeof superviseServer>[0]>;

async function start(mode: string, given: Options | ((log: string) => Options) = {}) {
  const log = join(mkdtempSync(join(tmpdir(), "tansu-supervisor-")), "events.log");
  writeFileSync(log, "");
  const overrides = typeof given === "function" ? given(log) : given;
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

  it("starts the server again at once when it exits asking for a restart", async () => {
    expect(RESTART_EXIT_CODE).toBe(75);
    const { supervisor, lines, events } = await start("restart-once");
    await until(() => supervisor.state === "ready");
    expect(events()).toEqual(["start", "start"]);
    expect(lines).toContain("supervisor: server asked for a restart");
    expect(lines.some((l) => l.includes("restarting in"))).toBe(false);
  });

  describe("after a plugin change", () => {
    // A marker in memory; rollback appends "rollback" to the fake server's log.
    function change(rollback: (log: string) => Promise<void> = async (log) => appendFileSync(log, "rollback\n")) {
      let marker: { package: string; version: string; rolledBack: boolean } | null = {
        package: "tansu-plugin-fixture",
        version: "1.0.0",
        rolledBack: false,
      };
      const calls: string[] = [];
      const options = (log: string): Options => ({
        pluginChange: {
          read: () => marker,
          rollback: async () => {
            calls.push("rollback");
            await rollback(log);
            if (marker) marker = { ...marker, rolledBack: true };
          },
          clear: () => {
            calls.push("clear");
            marker = null;
          },
        } satisfies PluginChange,
      });
      return { options, calls, marker: () => marker };
    }

    it("clears the change once the server is ready", async () => {
      const pending = change();
      const { supervisor, lines } = await start("ready", pending.options);
      await until(() => supervisor.state === "ready");
      expect(pending.calls).toEqual(["clear"]);
      expect(pending.marker()).toBeNull();
      expect(lines).toContain("supervisor: plugin change confirmed");
    });

    it("retries once, then restores the previous plugins and boots again", async () => {
      const pending = change();
      const { supervisor, lines, events } = await start("crash-until-rollback", pending.options);
      await until(() => supervisor.state === "ready");
      expect(events()).toEqual(["start", "start", "rollback", "start"]);
      expect(pending.calls).toEqual(["rollback", "clear"]);
      expect(lines).toEqual(
        expect.arrayContaining([
          "supervisor: server exited with code 1; restarting in 50 ms",
          "supervisor: server exited with code 1; restoring the plugins from before tansu-plugin-fixture@1.0.0",
          "supervisor: previous plugins restored",
          "supervisor: plugin change confirmed",
        ]),
      );
    });

    it("rolls back only once, then keeps backing off", async () => {
      const pending = change(async () => {});
      const { lines } = await start("crash", pending.options);
      await until(() => lines.filter((l) => l.includes("restarting in")).length >= 3);
      expect(pending.calls).toEqual(["rollback"]);
      expect(pending.marker()).toMatchObject({ rolledBack: true });
    });

    function safeStore() {
      const calls: unknown[] = [];
      return {
        calls,
        options: (log: string): Options => ({
          ...change().options(log),
          safeMode: { enter: (record) => calls.push(record), leave: () => calls.push("leave") },
          now: () => new Date("2026-01-02T03:04:05Z"),
          forward: () => {},
        }),
      };
    }

    it("starts in safe mode when the boot after the rollback fails too, with the culprit and the last lines", async () => {
      const store = safeStore();
      const { supervisor, lines, events } = await start("safe-mode", store.options);
      await until(() => supervisor.state === "ready");
      expect(events()).toEqual(["start", "start", "rollback", "start", "start safe"]);
      expect(lines).toContain("supervisor: server exited with code 1 after the rollback too; starting in safe mode");
      expect(lines).toContain("supervisor: server ready in safe mode");
      expect(store.calls).toHaveLength(1);
      const record = store.calls[0] as { log: string[] };
      expect(record).toMatchObject({
        package: "tansu-plugin-fixture",
        version: "1.0.0",
        action: "install",
        at: "2026-01-02T03:04:05.000Z",
      });
      // Three boots of three lines each, the long one cut.
      expect(record.log).toHaveLength(9);
      expect(record.log[0]).toBe("server: listening");
      expect(record.log[2]).toHaveLength(1000);
    });

    it("leaves safe mode when the server asks for a restart", async () => {
      const store = safeStore();
      const { supervisor, lines, events } = await start("safe-mode-leave", store.options);
      await until(() => events().at(-1) === "start" && events().includes("left") && supervisor.state === "ready");
      expect(events().slice(-3)).toEqual(["start safe", "left", "start"]);
      expect(store.calls.at(-1)).toBe("leave");
      expect(lines).toContain("supervisor: leaving safe mode");
    });

    it("keeps the last lines only", async () => {
      const store = safeStore();
      const { supervisor } = await start("chatty", store.options);
      await until(() => supervisor.state === "ready");
      const record = store.calls[0] as { log: string[] };
      expect(record.log).toHaveLength(SAFE_MODE_LOG_LINES);
      expect(record.log.at(-1)).toBe("line 199");
    });

    it("backs off when the rollback itself fails", async () => {
      const pending = change(async () => {
        throw new Error("npm ci failed");
      });
      const { supervisor, lines, events } = await start("crash", pending.options);
      await until(() => lines.includes("supervisor: restoring the previous plugins failed: npm ci failed"));
      expect(supervisor.state).toBe("backoff");
      await until(() => events().length >= 3);
    });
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
