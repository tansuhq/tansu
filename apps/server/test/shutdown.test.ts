import { describe, expect, it, vi } from "vitest";
import { createShutdown } from "../src/shutdown.ts";

function shutdown(steps: (() => unknown)[], timeoutMs = 1000) {
  const exit = vi.fn();
  const lines: string[] = [];
  return { stop: createShutdown({ steps, exit, log: (line) => lines.push(line), timeoutMs }), exit, lines };
}

describe("createShutdown", () => {
  it("runs the steps in order, then exits with the code", async () => {
    const done: string[] = [];
    const { stop, exit, lines } = shutdown([
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        done.push("connections");
        expect(exit).not.toHaveBeenCalled();
      },
      () => done.push("database"),
    ]);
    await stop(75);
    expect(done).toEqual(["connections", "database"]);
    expect(exit).toHaveBeenCalledExactlyOnceWith(75);
    expect(lines).toEqual([]);
  });

  it("closes once however many signals arrive", async () => {
    const step = vi.fn();
    const { stop, exit } = shutdown([step]);
    await Promise.all([stop(0), stop(0), stop(75)]);
    expect(step).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("goes on past a step that fails, naming the error without its message", async () => {
    const last = vi.fn();
    const { stop, exit, lines } = shutdown([
      () => {
        throw new TypeError("a private detail");
      },
      () => Promise.reject("not an Error"),
      last,
    ]);
    await stop(0);
    expect(last).toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(0);
    expect(lines).toEqual(["server: closing failed: TypeError", "server: closing failed: Error"]);
  });

  it("exits when a step does not finish in time", async () => {
    const { stop, exit, lines } = shutdown([() => new Promise(() => {})], 20);
    await stop(0);
    expect(exit).toHaveBeenCalledWith(0);
    expect(lines).toEqual(["server: not closed after 20 ms; exiting"]);
  });
});
