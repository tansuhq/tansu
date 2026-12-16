import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginManifest } from "@tansuhq/sdk";
import { describe, expect, it } from "vitest";
import { readSpecs, specKey } from "../src/specs.ts";

const kpi = { spec: 1, type: "kpi", title: "ledger:kpi.balance", data: { path: "kpi/balance" }, format: "money" };

function pkg(files: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), "tansu-specs-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), typeof content === "string" ? content : JSON.stringify(content));
  }
  return dir;
}

const manifest = (ui: PluginManifest["ui"]) =>
  ({ manifest: 1, id: "ledger", kind: "domain", runtimes: ["node"], ui }) as PluginManifest;

describe("readSpecs", () => {
  it("resolves pages, with their block files, and widgets", () => {
    const dir = pkg({
      "ui/balance.kpi.json": kpi,
      "ui/overview.page.json": {
        spec: 1,
        type: "page",
        title: "ledger:pages.o",
        blocks: [{ block: "ui/balance.kpi.json" }],
      },
    });
    const log: string[] = [];
    const specs = readSpecs(
      [
        {
          id: "ledger",
          dir,
          manifest: manifest({
            pages: [
              { id: "overview", title: "ledger:pages.o", spec: "ui/overview.page.json" },
              { id: "custom", title: "ledger:pages.c", module: "ui/custom.js" },
            ],
            widgets: [{ id: "balance", title: "ledger:w.b", spec: "ui/balance.kpi.json", size: { w: 4, h: 2 } }],
          }),
        },
      ],
      (line) => log.push(line),
    );
    expect(specs.get(specKey("ledger", "page", "overview"))).toEqual({
      ok: true,
      spec: { spec: 1, type: "page", title: "ledger:pages.o", blocks: [{ block: kpi }] },
    });
    expect(specs.get(specKey("ledger", "widget", "balance"))).toEqual({ ok: true, spec: kpi });
    expect(specs.has(specKey("ledger", "page", "custom"))).toBe(false);
    expect(log).toEqual([]);
  });

  it("disables, with a logged reason, a spec that is invalid, not JSON, missing or a link out of the package", () => {
    const outside = pkg({ "secret.json": kpi });
    const dir = pkg({ "ui/bad.kpi.json": { ...kpi, format: "currency" }, "ui/text.kpi.json": "not json" });
    symlinkSync(join(outside, "secret.json"), join(dir, "ui", "link.kpi.json"));
    const log: string[] = [];
    const widget = (id: string, spec: string) => ({ id, title: "ledger:w.x", spec, size: { w: 4, h: 2 } });
    const specs = readSpecs(
      [
        {
          id: "ledger",
          dir,
          manifest: manifest({
            widgets: [
              widget("bad", "ui/bad.kpi.json"),
              widget("text", "ui/text.kpi.json"),
              widget("gone", "ui/gone.kpi.json"),
              widget("link", "ui/link.kpi.json"),
            ],
          }),
        },
      ],
      (line) => log.push(line),
    );
    const reason = (id: string) => {
      const resolved = specs.get(specKey("ledger", "widget", id));
      return resolved && !resolved.ok ? resolved.reason : null;
    };
    expect(reason("bad")).toMatch(/^ui\/bad\.kpi\.json at format: /);
    expect(reason("text")).toBe("ui/text.kpi.json: not valid JSON");
    expect(reason("gone")).toBe("ui/gone.kpi.json: not found");
    expect(reason("link")).toBe("ui/link.kpi.json: it leaves the plugin's package");
    expect(log.map((line) => JSON.parse(line).widget)).toEqual(["bad", "text", "gone", "link"]);
    expect(JSON.parse(log[0] ?? "{}")).toMatchObject({ level: "warn", message: "widget disabled", plugin: "ledger" });
  });
});
