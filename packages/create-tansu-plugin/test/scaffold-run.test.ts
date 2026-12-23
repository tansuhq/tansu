import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { checkPageCss, validatePlugin } from "@tansuhq/cli";
import { afterAll, describe, expect, it } from "vitest";
import { scaffold } from "../src/index.ts";

// What `npm create tansu-plugin` gives an author must be valid and pass its
// own tests (M2-21). The plugin goes inside this package, so Node resolves
// @tansuhq/sdk and the rest from the repository's workspace, as an install would.

const here = new URL(".", import.meta.url).pathname;
const area = join(here, "..", ".scaffold");
const target = join(area, "reading-list");
afterAll(() => rmSync(area, { recursive: true, force: true }));

const require = createRequire(import.meta.url);
const vitest = join(require.resolve("vitest/package.json"), "..", "vitest.mjs");
const tsc = join(require.resolve("typescript/package.json"), "..", "bin", "tsc");
const node = (args: string[]) =>
  spawnSync(process.execPath, args, { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" }, timeout: 90_000 });

describe("a scaffolded plugin", () => {
  rmSync(area, { recursive: true, force: true });
  scaffold(target, { id: "reading-list", version: "0.0.0" });

  it("passes tansu plugin validate before its first build", () => {
    expect(validatePlugin(target, { unbuilt: true })).toEqual([]);
  });

  it("passes its own tests", () => {
    const run = node([
      vitest,
      "run",
      "--root",
      target,
      "--config",
      join(here, "fixtures", "scaffold.vitest.config.ts"),
    ]);
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    expect(run.stdout).toMatch(/Tests\s+9 passed/);
  }, 120_000);

  it("type-checks with its own tsconfig", () => {
    const run = node([tsc, "-p", join(target, "tsconfig.json"), "--noEmit", "--customConditions", "@tansuhq/source"]);
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
  }, 120_000);

  it("compiles a stylesheet for its custom page that the install check accepts", async () => {
    const file = join(target, "src", "pages", "pages.css");
    const compiler = await compile(readFileSync(file, "utf8"), { base: dirname(file), from: file, onDependency() {} });
    const css = compiler.build(new Scanner({ sources: compiler.sources }).scan());
    expect(css).toContain('[data-tansu-plugin="reading-list"] .tracking-wide');
    expect(checkPageCss(css, "reading-list")).toEqual([]);
  });
});
