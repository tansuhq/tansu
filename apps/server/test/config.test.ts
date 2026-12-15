import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfigOrExit } from "../src/config.ts";

function fakeProcess() {
  const lines: string[] = [];
  let code: number | null = null;
  return {
    lines,
    code: () => code,
    io: {
      warn: (line: string) => lines.push(line),
      exit: (status: number): never => {
        code = status;
        throw new Error("exit");
      },
    },
  };
}

describe("loadConfigOrExit", () => {
  it("reads *_FILE variables from disk and returns the configuration", () => {
    const dir = mkdtempSync(join(tmpdir(), "tansu-config-"));
    writeFileSync(join(dir, "port"), "8088\n");
    const proc = fakeProcess();
    const config = loadConfigOrExit({ TANSU_PORT_FILE: join(dir, "port"), TANSU_EXTRA: "1" }, proc.io);
    expect(config.port).toBe(8088);
    expect(proc.lines).toEqual(["config: TANSU_EXTRA is not a known variable and is ignored"]);
    expect(proc.code()).toBeNull();
  });

  it("prints every error and exits with status 1", () => {
    const proc = fakeProcess();
    expect(() =>
      loadConfigOrExit({ TANSU_PORT: "99999", TANSU_PUBLIC_URL_FILE: "/nonexistent/tansu-secret" }, proc.io),
    ).toThrow("exit");
    expect(proc.code()).toBe(1);
    expect(proc.lines).toEqual([
      "config: TANSU_PUBLIC_URL_FILE: the file cannot be read",
      "config: TANSU_PORT: must be a whole number from 1 to 65535",
      "config: invalid configuration, exiting",
    ]);
  });
});

describe("loadConfigOrExit with the real process", () => {
  afterEach(() => vi.restoreAllMocks());

  it("writes to stderr and calls process.exit(1)", () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("exit");
    }) as never);
    expect(() => loadConfigOrExit({ TANSU_LOG_LEVEL: "loud" })).toThrow("exit");
    expect(exit).toHaveBeenCalledWith(1);
    expect(stderr).toHaveBeenCalledWith("config: TANSU_LOG_LEVEL: must be one of debug, info, warn, error");
  });
});
