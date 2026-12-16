import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { localeRoutes, readLocales } from "../src/locales.ts";

function plugin(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "tansu-locales-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

describe("readLocales", () => {
  it("reads every <lang>.json of each ready plugin's locales directory", () => {
    const dir = plugin({ "locales/en.json": '{"name":"Ledger"}', "locales/it.json": '{"name":"Registro"}' });
    const warnings: string[] = [];
    const locales = readLocales([{ id: "ledger", dir, locales: "locales" }], (line) => warnings.push(line));
    expect(locales.get("ledger/en")).toEqual({ name: "Ledger" });
    expect(locales.get("ledger/it")).toEqual({ name: "Registro" });
    expect(warnings).toEqual([]);
  });

  it("skips, with a warning, a file that is not a JSON object, a name that is not a language and a link out", () => {
    const outside = plugin({ "secret.json": '{"leak":true}' });
    const dir = plugin({
      "locales/en.json": "not json",
      "locales/it.json": "[1, 2]",
      "locales/README.md": "notes",
      "locales/english.json": "{}",
    });
    symlinkSync(join(outside, "secret.json"), join(dir, "locales", "fr.json"));
    const warnings: string[] = [];
    const locales = readLocales(
      [
        { id: "ledger", dir, locales: "locales" },
        { id: "ghost", dir, locales: "missing" },
      ],
      (line) => warnings.push(line),
    );
    expect([...locales.keys()]).toEqual([]);
    expect(warnings.map((line) => JSON.parse(line).file).sort()).toEqual(["en.json", "fr.json", "it.json", "missing"]);
  });
});

describe("localeRoutes", () => {
  const app = () => {
    const api = new Hono().basePath("/api");
    localeRoutes(api, new Map([["ledger/en", { name: "Ledger" }]]));
    return api;
  };

  it("serves a namespace as JSON that the browser revalidates", async () => {
    const response = await app().request("/api/_tansu/locales/ledger/en");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ name: "Ledger" });
    expect(response.headers.get("cache-control")).toBe("no-cache");
  });

  it("answers 404 for an unknown namespace or language", async () => {
    expect((await app().request("/api/_tansu/locales/ledger/it")).status).toBe(404);
    expect((await app().request("/api/_tansu/locales/nobody/en")).status).toBe(404);
    expect((await app().request("/api/_tansu/locales/..%2Fetc/en")).status).toBe(404);
  });
});
