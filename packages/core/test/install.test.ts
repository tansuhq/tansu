import { describe, expect, it } from "vitest";
import {
  candidateDetails,
  checkInstallCandidate,
  type InstalledPlugin,
  isRegistryName,
  isVersionSpec,
  packumentUrl,
  resolveVersion,
} from "../src/plugins/install.ts";

describe("isRegistryName", () => {
  it("accepts plain and scoped registry names", () => {
    for (const name of ["tansu-plugin-x", "@acme/tansu-budget", "a", "x.y_z~1", `p${"a".repeat(213)}`])
      expect(isRegistryName(name), name).toBe(true);
  });

  it("rejects URLs, git, file and tarball specs, and names npm would refuse", () => {
    for (const name of [
      "",
      "https://evil.example/x.tgz",
      "git+ssh://git@github.com/a/b.git",
      "github:a/b",
      "file:../x",
      "../x",
      "./x",
      "/abs/x",
      "a/b",
      "@scope",
      "@scope/",
      "@/x",
      "Upper",
      ".hidden",
      "_under",
      "-flag",
      "@-scope/x",
      "x@1.0.0",
      "x y",
      "x\n",
      "node_modules",
      "favicon.ico",
      `p${"a".repeat(214)}`,
    ])
      expect(isRegistryName(name), JSON.stringify(name)).toBe(false);
  });
});

describe("isVersionSpec", () => {
  it("accepts an exact version, a range or a dist-tag", () => {
    for (const spec of ["1.2.3", "1.2.3-beta.1", "^1.2.0", "~0.3", "1.x", ">=1 <2", "latest", "next"])
      expect(isVersionSpec(spec), spec).toBe(true);
  });

  it("rejects anything that is not, including specs npm would read as a location", () => {
    for (const spec of ["", "file:x", "../x", "https://x", "git+https://x", "npm:other@1", "a b c", "1.0.0 || ./x"])
      expect(isVersionSpec(spec), spec).toBe(false);
  });
});

describe("packumentUrl", () => {
  it("escapes the scope's slash and keeps the registry's path", () => {
    expect(packumentUrl("https://registry.npmjs.org/", "@acme/x")).toBe("https://registry.npmjs.org/@acme%2fx");
    expect(packumentUrl("http://nas.local:4873/npm/", "x")).toBe("http://nas.local:4873/npm/x");
  });
});

describe("resolveVersion", () => {
  const packument = {
    "dist-tags": { latest: "1.2.0", next: "2.0.0-rc.1" },
    versions: { "1.0.0": {}, "1.2.0": {}, "1.3.0-beta.1": {}, "2.0.0-rc.1": {} },
  };

  it("resolves an exact version, a range and a dist-tag to a published version", () => {
    expect(resolveVersion(packument, "1.0.0")).toBe("1.0.0");
    expect(resolveVersion(packument, "^1.0.0")).toBe("1.2.0");
    expect(resolveVersion(packument, "latest")).toBe("1.2.0");
    expect(resolveVersion(packument, "next")).toBe("2.0.0-rc.1");
  });

  it("returns null when nothing matches", () => {
    expect(resolveVersion(packument, "3.0.0")).toBeNull();
    expect(resolveVersion(packument, "^3")).toBeNull();
    expect(resolveVersion(packument, "beta")).toBeNull();
    expect(resolveVersion({}, "latest")).toBeNull();
    expect(resolveVersion({ "dist-tags": { latest: "9.9.9" }, versions: {} }, "latest")).toBeNull();
  });
});

describe("checkInstallCandidate", () => {
  const contracts = new Set(["greeting@1", "other@1"]);
  const installed: InstalledPlugin[] = [
    { packageName: "@tansuhq/plugin-greeting", pluginId: "greeting", provides: ["greeting@1"] },
  ];
  const base = {
    name: "tansu-plugin-hello",
    version: "1.0.0",
    engines: { tansu: ">=0.0.0" },
    tansu: { manifest: 1, id: "hello", kind: "domain", runtimes: ["node"], requires: ["greeting@1"] },
  };
  const check = (doc: Record<string, unknown>) =>
    checkInstallCandidate(doc, { coreVersion: "0.4.0", runtime: "node", contracts, installed });

  it("accepts a valid plugin whose requires are met", () => {
    expect(check(base)).toEqual({ ok: true, pluginId: "hello" });
  });

  it("rejects a bad manifest before anything is installed", () => {
    expect(check({ ...base, tansu: undefined })).toEqual({ ok: false, reason: "invalid manifest: no manifest" });
    const result = check({ ...base, tansu: { ...base.tansu, id: "Bad Id" } });
    expect(result.ok === false && result.reason).toMatch(/^invalid manifest: tansu\.id: /);
  });

  it("rejects an engines mismatch or a missing range", () => {
    expect(check({ ...base, engines: { tansu: "^1.0.0" } })).toEqual({
      ok: false,
      reason: "engines.tansu ^1.0.0 excludes this core (0.4.0)",
    });
    expect(check({ ...base, engines: {} })).toEqual({
      ok: false,
      reason: "engines.tansu is missing or not a semver range",
    });
  });

  it("rejects a plugin without this runtime, an unknown contract or an unmet requires", () => {
    expect(check({ ...base, tansu: { ...base.tansu, runtimes: ["workerd"] } })).toEqual({
      ok: false,
      reason: "runtimes does not include node",
    });
    expect(check({ ...base, tansu: { ...base.tansu, requires: ["nope@1"] } })).toEqual({
      ok: false,
      reason: "nope@1 is not a contract this core knows",
    });
    expect(check({ ...base, tansu: { ...base.tansu, requires: ["other@1"] } })).toEqual({
      ok: false,
      reason: "requires other@1, which no installed plugin provides",
    });
  });

  it("rejects an id another package already uses, but not an upgrade of the same package", () => {
    const doc = { ...base, tansu: { ...base.tansu, id: "greeting", requires: [] } };
    expect(check(doc)).toEqual({ ok: false, reason: "plugin id greeting is taken by @tansuhq/plugin-greeting" });
    expect(check({ ...doc, name: "@tansuhq/plugin-greeting" })).toEqual({ ok: true, pluginId: "greeting" });
  });

  it("rejects native code the registry metadata already declares", () => {
    expect(check({ ...base, gypfile: true })).toEqual({ ok: false, reason: "the package builds native code" });
  });

  it("skips the runtime check for a theme", () => {
    const doc = {
      ...base,
      tansu: { manifest: 1, id: "dusk", kind: "theme", theme: { css: "t.css", palette: "p.json", modes: ["dark"] } },
    };
    expect(check(doc)).toEqual({ ok: true, pluginId: "dusk" });
  });
});

describe("candidateDetails", () => {
  const installed: InstalledPlugin[] = [
    { packageName: "@tansuhq/plugin-greeting", pluginId: "greeting", provides: ["greeting@1"] },
    { packageName: "tansu-plugin-hello", pluginId: "hello", provides: ["other@1"] },
  ];
  const doc = (extra: Record<string, unknown> = {}, tansu: Record<string, unknown> = {}) => ({
    name: "tansu-plugin-hello",
    version: "1.0.0",
    engines: { tansu: ">=0.0.0" },
    tansu: { manifest: 1, id: "hello", kind: "domain", runtimes: ["node"], ...tansu },
    ...extra,
  });
  const details = (d: Record<string, unknown>) => candidateDetails(d, { coreVersion: "0.4.0", installed });

  it("describes the manifest, the engines range and each requires against the ready plugins", () => {
    expect(details(doc({}, { provides: ["x@1"], requires: ["greeting@1", "other@1"] }))).toEqual({
      pluginId: "hello",
      kind: "domain",
      engines: ">=0.0.0",
      enginesSatisfied: true,
      provides: ["x@1"],
      // other@1 comes from the package being replaced, so it does not count.
      requires: [
        { contract: "greeting@1", satisfied: true },
        { contract: "other@1", satisfied: false },
      ],
    });
  });

  it("reports a missing or excluding engines range, and null for a bad manifest", () => {
    expect(details(doc({ engines: { tansu: "^9.0.0" } }))).toMatchObject({
      engines: "^9.0.0",
      enginesSatisfied: false,
    });
    expect(details(doc({ engines: undefined }))).toMatchObject({ engines: null, enginesSatisfied: false });
    expect(details(doc({ engines: { tansu: "not a range" } }))).toMatchObject({ engines: null });
    expect(details(doc({}, { kind: "nonsense" }))).toBeNull();
    expect(details({ name: "x" })).toBeNull();
  });
});
