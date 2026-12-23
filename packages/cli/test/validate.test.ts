import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { main } from "../src/main.ts";
import { validatePlugin } from "../src/validate.ts";

// biome-ignore lint/suspicious/noExplicitAny: tests reach into arbitrary package.json fields to break them.
type Pkg = Record<string, any>;

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

/** A copy of a fixture, changed by `edit`, in a scratch directory. */
function copy(name: string, edit: (dir: string, pkg: Pkg) => void = () => {}) {
  const dir = join(mkdtempSync(join(tmpdir(), "tansu-validate-")), name);
  cpSync(join(fixtures, name), dir, { recursive: true });
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  edit(dir, pkg);
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  return dir;
}

const fields = (dir: string) => validatePlugin(dir).map((p) => `${p.field}: ${p.message}`);

describe("validatePlugin", () => {
  it("accepts the valid fixtures", () => {
    expect(validatePlugin(join(fixtures, "savings-goals"))).toEqual([]);
    expect(validatePlugin(join(fixtures, "harbour-theme"))).toEqual([]);
  });

  it("requires the tansu-plugin keyword and an engines.tansu range", () => {
    expect(fields(copy("savings-goals", (_, pkg) => (pkg.keywords = ["finance"])))).toEqual([
      'keywords: must include "tansu-plugin", so the catalog lists the package',
    ]);
    expect(fields(copy("savings-goals", (_, pkg) => delete pkg.engines))[0]).toMatch(/^engines\.tansu:/);
    expect(fields(copy("savings-goals", (_, pkg) => (pkg.engines.tansu = "soon")))[0]).toMatch(/^engines\.tansu:/);
  });

  it("reports manifest errors with their path", () => {
    expect(fields(copy("savings-goals", (_, pkg) => (pkg.tansu.id = "api")))).toContain(
      "tansu.id: this id is reserved for the core",
    );
    expect(fields(copy("savings-goals", (_, pkg) => (pkg.tansu.requires = ["asset-balances"])))).toEqual([
      "tansu.requires[0]: a contract id is name@major, such as asset-balances@1",
    ]);
    expect(fields(copy("savings-goals", (_, pkg) => (pkg.tansu.ui.widgets[0].size.h = 9)))[0]).toMatch(
      /^tansu\.ui\.widgets\[0\]\.size\.h:/,
    );
    expect(fields(copy("savings-goals", (_, pkg) => delete pkg.tansu))).toEqual([
      'tansu: missing: the "tansu" field holds the manifest',
    ]);
  });

  it("reports a string in the manifest, a spec, a table's form or the settings that English lacks, once each", () => {
    const { ui } = JSON.parse(readFileSync(join(fixtures, "savings-goals/package.json"), "utf8")).tansu;
    const keyless = copy("savings-goals", (d) => {
      writeFileSync(join(d, "locales/en.json"), JSON.stringify({ pages: { goals: "Goals" }, left_other: "left" }));
      const title = "savings-goals:left"; // a plural: only its forms are in the file
      const table = {
        spec: 1,
        type: "table",
        title,
        data: { path: "goals" },
        columns: [{ field: "name", label: "savings-goals:cols.name" }],
        remove: {
          form: {
            spec: 1,
            type: "form",
            title: "savings-goals:cols.name",
            fields: [],
            submit: { method: "DELETE", path: "goals", label: "savings-goals:remove" },
          },
        },
      };
      writeFileSync(join(d, ui.widgets[0].spec), JSON.stringify(table));
    });
    const problems = fields(keyless);
    expect(problems).toContain("tansu.locales: locales/en.json has no pages.planner");
    expect(problems).toContain("tansu.locales: locales/en.json has no remove");
    expect(problems.filter((line) => line.endsWith("no cols.name"))).toHaveLength(1);
    expect(problems.filter((line) => /no (pages\.goals|left)$/.test(line))).toEqual([]);
    expect(
      fields(copy("savings-goals", (d) => writeFileSync(join(d, "locales/en.json"), "{"))).filter((l) =>
        /en\.json/.test(l),
      ),
    ).toEqual(["tansu.locales: locales/en.json: not valid JSON"]);
  });

  it("validates page and widget specs against the declarative spec, with a page's block files", () => {
    const broken = copy("savings-goals", (d) => {
      writeFileSync(join(d, "ui/progress.widget.json"), JSON.stringify({ spec: 1, type: "kpi", title: "Progress" }));
    });
    expect(fields(broken)).toEqual([
      expect.stringMatching(/^tansu\.ui\.pages\[0\]\.spec: ui\/progress\.widget\.json at title: /),
      expect.stringMatching(/^tansu\.ui\.widgets\[0\]\.spec: ui\/progress\.widget\.json at title: /),
    ]);
    const notJson = copy("savings-goals", (d) => writeFileSync(join(d, "ui/goals.page.json"), "{"));
    expect(fields(notJson)).toEqual(["tansu.ui.pages[0].spec: ui/goals.page.json: not valid JSON"]);
    const missingBlock = copy("savings-goals", (d) =>
      writeFileSync(
        join(d, "ui/goals.page.json"),
        JSON.stringify({
          spec: 1,
          type: "page",
          title: "savings-goals:pages.goals",
          blocks: [{ block: "ui/gone.json" }],
        }),
      ),
    );
    expect(fields(missingBlock)).toEqual(["tansu.ui.pages[0].spec: ui/gone.json: not found"]);
  });

  it("wants nav icons from @tansuhq/ui's set", () => {
    expect(fields(copy("savings-goals", (_, pkg) => (pkg.tansu.ui.nav[0].icon = "unicorn")))).toEqual([
      expect.stringMatching(
        /^tansu\.ui\.nav\[0\]\.icon: unicorn: not in @tansuhq\/ui's icon set \(banknote, .*wallet\)$/,
      ),
    ]);
  });

  it("reports every missing referenced file", () => {
    const dir = copy("savings-goals", (d) => {
      rmSync(join(d, "ui/progress.widget.json"));
      rmSync(join(d, "pages"), { recursive: true });
    });
    expect(fields(dir)).toEqual([
      "tansu.ui.pages[1].module: pages/planner.js: not found",
      "tansu.ui.widgets[0].spec: ui/progress.widget.json: not found",
      // The goals page reads the widget's file as one of its blocks.
      "tansu.ui.pages[0].spec: ui/progress.widget.json: not found",
    ]);
  });

  it("lets a custom page's module be missing before the build, with --unbuilt, and nothing else", () => {
    const dir = copy("savings-goals", (d) => {
      rmSync(join(d, "ui/progress.widget.json"));
      rmSync(join(d, "pages"), { recursive: true });
    });
    expect(validatePlugin(dir, { unbuilt: true }).map((p) => `${p.field}: ${p.message}`)).toEqual([
      "tansu.ui.widgets[0].spec: ui/progress.widget.json: not found",
      "tansu.ui.pages[0].spec: ui/progress.widget.json: not found",
    ]);
    const lines: string[] = [];
    expect(
      main(
        ["plugin", "validate", "--unbuilt", dir],
        () => {},
        (line) => lines.push(line),
      ),
    ).toBe(1);
    expect(lines.some((line) => line.includes("pages/planner.js"))).toBe(false);
  });

  it("refuses a flag the command does not take", () => {
    const errors: string[] = [];
    expect(
      main(
        ["plugin", "validate", "--fast", "x"],
        () => {},
        (line) => errors.push(line),
      ),
    ).toBe(2);
    expect(
      main(
        ["theme", "check", "--unbuilt", "x"],
        () => {},
        (line) => errors.push(line),
      ),
    ).toBe(2);
    expect(errors[0]).toContain("[--unbuilt]");
  });

  it("reports a file where a directory belongs, and the reverse", () => {
    const dir = copy("savings-goals", (_, pkg) => {
      pkg.tansu.migrations = "config.schema.json";
      pkg.tansu.configSchema = "locales";
    });
    expect(fields(dir)).toEqual([
      "tansu.configSchema: locales: is a dir, expected a file",
      "tansu.migrations: config.schema.json: is a file, expected a dir",
    ]);
  });

  it("checks the settings schema and the English locale", () => {
    expect(fields(copy("savings-goals", (d) => writeFileSync(join(d, "config.schema.json"), "{ nope")))).toEqual([
      "tansu.configSchema: config.schema.json: not valid JSON",
    ]);
    expect(
      fields(copy("savings-goals", (d) => writeFileSync(join(d, "config.schema.json"), '{"type":"array"}'))),
    ).toEqual(['tansu.configSchema: config.schema.json: (root): the root is "type": "object"']);
    const secret = '{"type":"object","properties":{"key":{"type":"string","x-tansu-secret":true,"default":"x"}}}';
    expect(fields(copy("savings-goals", (d) => writeFileSync(join(d, "config.schema.json"), secret)))).toEqual([
      "tansu.configSchema: config.schema.json: key: a secret has no default: the schema is public",
    ]);
    expect(fields(copy("savings-goals", (d) => rmSync(join(d, "locales/en.json"))))).toEqual([
      "tansu.locales: locales/en.json: not found; every plugin ships English",
    ]);
  });

  it("wants an entry point for code and none for a theme", () => {
    expect(fields(copy("savings-goals", (_, pkg) => delete pkg.exports))).toEqual([
      'exports["."]: the entry module, whose default export is definePlugin(…)',
    ]);
    expect(fields(copy("savings-goals", (_, pkg) => (pkg.exports = "./dist/index.js")))).toEqual([]);
    expect(fields(copy("savings-goals", (_, pkg) => (pkg.exports = { import: "./dist/index.js" })))).toEqual([]);
    expect(fields(copy("savings-goals", (_, pkg) => (pkg.exports = { "./extra": "./x.js" })))).toEqual([
      'exports["."]: the entry module, whose default export is definePlugin(…)',
    ]);
    expect(fields(copy("harbour-theme", (_, pkg) => (pkg.exports = { default: "./index.js" })))).toEqual([
      "exports: a theme plugin has no code and no entry point",
    ]);
    expect(fields(copy("harbour-theme", (_, pkg) => (pkg.exports = { ".": "./index.js" })))).toEqual([
      "exports: a theme plugin has no code and no entry point",
    ]);
  });

  it("reports a missing or malformed package.json", () => {
    const empty = mkdtempSync(join(tmpdir(), "tansu-validate-"));
    expect(fields(empty)).toEqual(["package.json: missing"]);
    writeFileSync(join(empty, "package.json"), "{");
    expect(fields(empty)).toEqual(["package.json: not valid JSON"]);
    writeFileSync(join(empty, "package.json"), "[]");
    expect(fields(empty)).toEqual(["package.json: not a JSON object"]);
  });
});

describe("tansu plugin validate", () => {
  const run = (...argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = main(
      argv,
      (line) => out.push(line),
      (line) => err.push(line),
    );
    return { code, out, err };
  };

  it("exits 0 for valid plugins and 1 when one is invalid", () => {
    const good = join(fixtures, "savings-goals");
    expect(run("plugin", "validate", good, join(fixtures, "harbour-theme"))).toMatchObject({ code: 0, err: [] });
    const bad = copy("savings-goals", (_, pkg) => (pkg.tansu.kind = "widget"));
    const result = run("plugin", "validate", good, bad);
    expect(result.code).toBe(1);
    expect(result.out).toEqual([`${good}: valid`]);
    expect(result.err[0]).toMatch(/: tansu\.kind: /);
  });

  it("exits 2 with usage for anything else", () => {
    expect(run().code).toBe(2);
    expect(run("plugin", "validate")).toMatchObject({
      code: 2,
      err: ["usage: tansu plugin validate [--unbuilt] <dir> [<dir>…]\n       tansu theme check <dir> [<dir>…]"],
    });
    expect(run("plugin", "publish", "x").code).toBe(2);
  });
});
