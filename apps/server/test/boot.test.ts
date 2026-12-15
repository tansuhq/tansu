import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { boot } from "../src/boot.ts";

function dirs() {
  const base = mkdtempSync(join(tmpdir(), "tansu-boot-"));
  const webRoot = join(base, "web");
  mkdirSync(webRoot);
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>t</title>");
  return { dataDir: join(base, "data"), webRoot };
}

describe("boot", () => {
  it("opens the database under the data directory, runs migrations, then reports ready", async () => {
    const { dataDir, webRoot } = dirs();
    let listened = false;
    const server = await boot({ dataDir, webRoot, listen: () => (listened = true) });
    expect(listened).toBe(true);
    try {
      expect((await server.app.request("/ready")).status).toBe(200);
      expect(existsSync(join(dataDir, "tansu.sqlite"))).toBe(true);
      const copy = new DatabaseSync(join(dataDir, "tansu.sqlite"), { readOnly: true });
      try {
        expect(copy.prepare("SELECT name FROM sqlite_schema WHERE name = '_tansu_migrations'").all()).toEqual([
          { name: "_tansu_migrations" },
        ]);
      } finally {
        copy.close();
      }
    } finally {
      await server.close();
    }
  });

  it("stays not ready, and rejects, when the database cannot be opened", async () => {
    const { webRoot } = dirs();
    const file = join(mkdtempSync(join(tmpdir(), "tansu-boot-")), "not-a-dir");
    writeFileSync(file, "x");
    await expect(boot({ dataDir: file, webRoot })).rejects.toThrow();
  });
});
