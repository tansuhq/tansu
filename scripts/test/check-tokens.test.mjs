import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { checkTokens, componentFiles, tokenViolations } from "../check-tokens.mjs";

const found = (source) => tokenViolations(source).map(({ line, rule }) => `${line}:${rule}`);

test("tokens and token utilities pass", () => {
  const source = [
    'export const Card = () => <div className="bg-surface text-muted rounded-md shadow-md border-token p-card" />;',
    'const style = { boxShadow: "var(--shadow-md)", borderRadius: "var(--radius-sm)" };',
    'document.getElementById("root"); const id = "#add-row"; const entity = "&#123;";',
    ".x { box-shadow: var(--shadow-sm) var(--shadow-sm) 0 var(--shadow-color); }",
  ].join("\n");
  assert.deepEqual(found(source), []);
});

test("hex colours and colour functions fail, with the line", () => {
  assert.deepEqual(found('const a = "#fff";\nconst b = { color: "#1A2b3C" };\nconst c = "#11223344";'), [
    "1:hex colour",
    "2:hex colour",
    "3:hex colour",
  ]);
  assert.deepEqual(found("const d = 'rgb(0 0 0)';\nconst e = `hsl(10 20% 30%)`;\nconst f = 'oklch(0.5 0.1 20)';"), [
    "1:colour function",
    "2:colour function",
    "3:colour function",
  ]);
});

test("hand-written radius classes fail; the token sizes pass", () => {
  assert.deepEqual(
    found(
      [
        '<div className="rounded-lg rounded-t-sm" />',
        '<div className="rounded-[4px]" />',
        '<div className="rounded-xl" />',
        '<div className="rounded-full rounded-tl-2xl" />',
        "<div style={{ borderRadius: 4 }} />",
        ".x { border-radius: 6px; }",
      ].join("\n"),
    ),
    ["2:radius class", "3:radius class", "4:radius class", "4:radius class", "5:inline radius", "6:inline radius"],
  );
});

test("inline shadows fail", () => {
  assert.deepEqual(
    found(
      [
        '<div className="shadow-[2px_2px_0_black]" />',
        '<div style={{ boxShadow: "2px 2px 0 black" }} />',
        ".x { box-shadow: 0 1px 2px black; }",
        '<div className="shadow-2xl" />',
      ].join("\n"),
    ),
    ["1:shadow class", "2:inline shadow", "3:inline shadow", "4:shadow class"],
  );
});

test("component sources are the shell, @tansuhq/ui and plugin sources; problems name the file", () => {
  const root = mkdtempSync(join(tmpdir(), "tansu-tokens-"));
  const write = (rel, content) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  };
  write("apps/web/src/App.tsx", 'export const App = () => <main className="bg-[#fff]" />;\n');
  write("apps/web/src/locales/en.json", '{ "a": "#fff" }');
  write("packages/ui/src/button.tsx", "export const B = 1;\n");
  write("plugins/demo/src/page.tsx", "\nconst c = 'rgb(1, 2, 3)';\n");
  write("plugins/demo/test/page.test.tsx", "const c = '#000';\n");
  write("apps/server/src/x.ts", "const c = '#000';\n");
  assert.deepEqual(
    componentFiles(root).map((file) => file.slice(root.length + 1)),
    ["apps/web/src/App.tsx", "packages/ui/src/button.tsx", "plugins/demo/src/page.tsx"],
  );
  assert.deepEqual(checkTokens(root), [
    "apps/web/src/App.tsx:1: hex colour (#fff)",
    "plugins/demo/src/page.tsx:2: colour function (rgb()",
  ]);
});
