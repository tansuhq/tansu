import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { checkI18n, compareLocales, localeDirs } from "../check-i18n.mjs";

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "tansu-i18n-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), typeof content === "string" ? content : JSON.stringify(content));
  }
  return root;
}

const en = { app: { title: "Tansu" }, items: { count_one: "{{count}} item", count_other: "{{count}} items" } };
const it = {
  app: { title: "Tansu" },
  items: { count_one: "{{count}} voce", count_many: "{{count}} di voci", count_other: "{{count}} voci" },
};

test("matching English and Italian pass", () => {
  assert.deepEqual(compareLocales({ en, it }), []);
});

test("a key missing on either side fails, naming it and the language", () => {
  assert.deepEqual(compareLocales({ en: { ...en, extra: "x" }, it: { ...it, altro: "y" } }).sort(), [
    "en: missing altro",
    "it: missing extra",
  ]);
  assert.deepEqual(compareLocales({ en: { a: { b: "x" } }, it: { a: { c: "x" } } }).sort(), [
    "en: missing a.c",
    "it: missing a.b",
  ]);
});

test("plurals need every form the language has: one and other in English, plus many in Italian", () => {
  const itWithoutMany = { ...it, items: { count_one: "1", count_other: "n" } };
  assert.deepEqual(compareLocales({ en, it: itWithoutMany }), ["it: items.count needs the forms one, many, other"]);
  const enWithMany = { ...en, items: { ...en.items, count_many: "lots" } };
  assert.deepEqual(compareLocales({ en: enWithMany, it }), ["en: items.count has a many form, which en does not use"]);
  const plainInIt = { ...it, items: { count: "n" } };
  assert.deepEqual(compareLocales({ en, it: plainInIt }).sort(), [
    "en: missing items.count",
    "it: missing items.count (plural)",
  ]);
});

test("a value that is not a string fails", () => {
  assert.deepEqual(compareLocales({ en: { a: 1 }, it: { a: "x" } }), ["en: a is not a string"]);
});

test("the shell, the mapping wizard and every standard plugin with locales are checked, and a missing language fails", () => {
  const root = tree({
    "apps/web/src/locales/en.json": en,
    "apps/web/src/locales/it.json": it,
    "packages/ui/src/mapping/locales/en.json": en,
    "packages/ui/src/mapping/locales/it.json": it,
    "plugins/ledger/package.json": { tansu: { id: "ledger", locales: "strings" } },
    "plugins/ledger/strings/en.json": { name: "Ledger" },
    "plugins/quiet/package.json": { tansu: { id: "quiet" } },
  });
  assert.deepEqual(
    localeDirs(root).map(({ namespace, dir }) => [namespace, dir.slice(root.length + 1)]),
    [
      ["tansu", "apps/web/src/locales"],
      ["mapping", "packages/ui/src/mapping/locales"],
      ["ledger", "plugins/ledger/strings"],
    ],
  );
  assert.deepEqual(checkI18n(root), ["ledger: it.json is missing"]);
});

test("an unreadable file is a problem, not a crash", () => {
  const root = tree({
    "apps/web/src/locales/en.json": "{",
    "apps/web/src/locales/it.json": it,
    "packages/ui/src/mapping/locales/en.json": en,
    "packages/ui/src/mapping/locales/it.json": it,
  });
  assert.deepEqual(checkI18n(root), ["tansu: en.json is not valid JSON"]);
});
