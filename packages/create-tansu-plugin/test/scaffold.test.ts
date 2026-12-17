import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { idProblem, main, ownVersion, scaffold, templateDir } from "../src/index.ts";

const roots: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "create-tansu-plugin-"));
  roots.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const walk = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));

describe("idProblem", () => {
  it("takes the manifest's plugin ids and explains the others", () => {
    expect(idProblem("notes")).toBeNull();
    expect(idProblem("reading-list")).toBeNull();
    expect(idProblem("Notes")).toMatch(/kebab-case/);
    expect(idProblem("tansu")).toMatch(/reserved/);
    expect(idProblem("x".repeat(40))).not.toBeNull();
  });
});

describe("scaffold", () => {
  it("writes the template with the id and table prefix in place of the placeholders", () => {
    const target = join(temp(), "reading-list");
    const written = scaffold(target, { id: "reading-list", version: "1.2.3" });
    expect(written).toContain(".gitignore");
    expect(written).not.toContain("gitignore");
    expect(written).toEqual(expect.arrayContaining(["package.json", "migrations/0001_create_notes.sql"]));
    for (const file of walk(target)) expect(readFileSync(file, "utf8")).not.toMatch(/__[A-Z_]+__/);
    const manifest = JSON.parse(readFileSync(join(target, "package.json"), "utf8"));
    expect(manifest.name).toBe("tansu-plugin-reading-list");
    expect(manifest.tansu.id).toBe("reading-list");
    expect(manifest.dependencies["@tansuhq/sdk"]).toBe("1.2.3");
    expect(manifest.tansu.ui.sdk).toBe("^1.2.3");
    expect(readFileSync(join(target, "migrations/0001_create_notes.sql"), "utf8")).toContain(
      "CREATE TABLE reading_list_notes",
    );
  });

  it("refuses a directory with files in it, and an id that cannot name a plugin", () => {
    const target = temp();
    writeFileSync(join(target, "keep.txt"), "mine");
    expect(() => scaffold(target, { id: "notes", version: "0.0.0" })).toThrow(/not empty/);
    expect(() => scaffold(join(temp(), "x"), { id: "Bad", version: "0.0.0" })).toThrow(/kebab-case/);
  });

  it("skips what a local install or build left in the template", () => {
    const template = temp();
    mkdirSync(join(template, "node_modules", "x"), { recursive: true });
    mkdirSync(join(template, "dist"));
    writeFileSync(join(template, "node_modules", "x", "a.js"), "");
    writeFileSync(join(template, "dist", "b.js"), "");
    writeFileSync(join(template, "package.json"), '{"name":"__PLUGIN_ID__"}');
    const target = join(temp(), "out");
    expect(scaffold(target, { id: "notes", version: "0.0.0", template })).toEqual(["package.json"]);
  });
});

describe("templateDir", () => {
  it("finds template/ from src/ and from dist/src/, and says when it is missing", () => {
    const fromSrc = templateDir();
    expect(readdirSync(fromSrc)).toContain("package.json");
    expect(templateDir(join(fromSrc, "..", "dist", "src", "main.js"))).toBe(fromSrc);
    expect(() => templateDir(join(temp(), "a", "b.js"))).toThrow(/template\/ is missing/);
  });
});

describe("the template", () => {
  it("pins every dependency to the version this repository installs", () => {
    const manifest = JSON.parse(readFileSync(join(templateDir(), "package.json"), "utf8"));
    const pinned = { ...manifest.dependencies, ...manifest.devDependencies } as Record<string, string>;
    const repo = join(templateDir(), "..", "..", "..");
    for (const [name, version] of Object.entries(pinned)) {
      if (version === "__TANSU_VERSION__") continue;
      const installed = JSON.parse(readFileSync(join(repo, "node_modules", name, "package.json"), "utf8"));
      expect(`${name}@${version}`).toBe(`${name}@${installed.version}`);
    }
  });
});

describe("main", () => {
  const run = (...argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    return {
      code: main(
        argv,
        (line) => out.push(line),
        (line) => err.push(line),
      ),
      out,
      err,
    };
  };

  it("names the plugin after the directory, without a tansu-plugin- prefix", () => {
    const target = join(temp(), "tansu-plugin-reading-list");
    const { code, out } = run(target);
    expect(code).toBe(0);
    expect(out[0]).toMatch(/^Created the plugin reading-list in /);
    expect(JSON.parse(readFileSync(join(target, "package.json"), "utf8")).tansu.id).toBe("reading-list");
  });

  it("takes the id from --id, with this package's version for the Tansu packages", () => {
    const target = join(temp(), "Mine");
    expect(run(target, "--id", "notes").code).toBe(0);
    const manifest = JSON.parse(readFileSync(join(target, "package.json"), "utf8"));
    expect(manifest.tansu.id).toBe("notes");
    expect(manifest.dependencies["@tansuhq/sdk"]).toBe(ownVersion());
  });

  it("explains a bad call, a bad id and a directory in use", () => {
    expect(run().code).toBe(2);
    expect(run("a", "b").err[0]).toMatch(/^usage:/);
    expect(run(join(temp(), "x"), "--id").code).toBe(2);
    const bad = run(join(temp(), "Mine"));
    expect(bad.code).toBe(2);
    expect(bad.err[0]).toMatch(/^mine|^Mine: .*pass another with --id/);
    const used = temp();
    writeFileSync(join(used, "keep.txt"), "");
    expect(run(used, "--id", "notes")).toMatchObject({ code: 1, err: [expect.stringMatching(/not empty/)] });
  });
});
