import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveSpec, TableDataSchema } from "@tansuhq/ui/spec";
import { expect, it } from "vitest";
import en from "../locales/en.json" with { type: "json" };
import it_ from "../locales/it.json" with { type: "json" };
import { fakeYahoo, history, start } from "./helpers.ts";

const dir = new URL("..", import.meta.url).pathname;
const text = (path: string) => readFileSync(join(dir, path), "utf8");
const files = readdirSync(join(dir, "ui")).map((file) => `ui/${file}`);

it("the page resolves, every file of ui/ in use, and names only strings both languages have", () => {
  const used = new Set(["ui/cached.page.json"]);
  const read = (path: string) => {
    used.add(path);
    return JSON.parse(text(path));
  };
  expect(resolveSpec("page", "ui/cached.page.json", read)).toMatchObject({ ok: true });
  expect([...used].sort()).toEqual(files.sort());

  const everything = [...files, "package.json", "config.schema.json", "src/routes.ts"].map(text).join("\n");
  const keys = [...everything.matchAll(/"yahoo-prices:([^"]+)"/g)].map(([, key]) => key as string);
  const errors = Object.keys(en.errors).map((key) => `errors.${key}`);
  for (const key of new Set([...keys, ...errors]))
    for (const strings of [en, it_]) {
      const found = key.split(".").reduce<unknown>((at, part) => (at as Record<string, unknown>)?.[part], strings);
      expect(found, key).toBeTypeOf("string");
    }
});

it("the table's data has the shape the shell expects, empty and with an instrument", async () => {
  const harness = await start(fakeYahoo({ TNSW: { currency: "EUR", closes: [["2030-07-12", 5]] } }));
  const rows = async () => TableDataSchema.parse(await (await harness.request("/cached")).json()).rows;
  expect(await rows()).toEqual([]);
  await history(harness, { symbol: "TNSW" });
  expect(await rows()).toHaveLength(1);
  harness.close();
});
