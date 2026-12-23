import { describe, expect, it } from "vitest";
import { importMap, SHARED, sharedEntries, sharedUrl } from "../src/shared/index.ts";

// Rule 24: each shim re-exports every runtime export of the module it wraps,
// so a React minor that adds an export cannot hide it from custom pages.

// The shims are plain JavaScript, with no types to check against.
const shim =
  (entry: string): (() => Promise<Record<string, unknown>>) =>
  () =>
    import(/* @vite-ignore */ `../src/shared/${entry}.js`);

const shims: Record<string, () => Promise<Record<string, unknown>>> = {
  react: shim("react"),
  "react/jsx-runtime": shim("jsx-runtime"),
  "@tansuhq/ui": shim("ui"),
  "@tansuhq/ui/spec": shim("ui-spec"),
  "@tansuhq/ui/chart": shim("ui-chart"),
};

// React is CommonJS: imported as ESM, its default export is module.exports,
// whose keys are the runtime exports.
const runtimeExports = async (specifier: string): Promise<string[]> => {
  const module = (await import(/* @vite-ignore */ specifier)) as Record<string, unknown>;
  return specifier.startsWith("react")
    ? Object.keys(module.default as object)
    : Object.keys(module).filter((name) => name !== "default");
};

describe("the shared-module shims", () => {
  it("cover exactly the shared specifiers", () => {
    expect(Object.keys(shims).sort()).toEqual(SHARED.map(({ specifier }) => specifier).sort());
  });

  for (const { specifier } of SHARED)
    it(`re-export every runtime export of ${specifier}`, async () => {
      const wrapped = await runtimeExports(specifier);
      expect(wrapped.length).toBeGreaterThan(0);
      const exported = await (shims[specifier] as () => Promise<Record<string, unknown>>)();
      const missing = wrapped.filter((name) => !(name in exported));
      expect(missing).toEqual([]);
    });

  it("give React's default export as well, for code that imports React as a whole", async () => {
    const react = await shim("react")();
    expect(react.default).toHaveProperty("useState");
  });
});

describe("the import map", () => {
  it("sends each shared specifier to its unhashed shim", () => {
    expect(importMap()).toEqual({
      imports: {
        react: "/shared/react.js",
        "react/jsx-runtime": "/shared/jsx-runtime.js",
        "@tansuhq/ui": "/shared/ui.js",
        "@tansuhq/ui/spec": "/shared/ui-spec.js",
        "@tansuhq/ui/chart": "/shared/ui-chart.js",
      },
    });
  });

  it("names a build entry for every shim, emitted where the map points", () => {
    const entries = sharedEntries("/src/shared");
    for (const { entry } of SHARED) {
      expect(entries[`shared/${entry}`]).toBe(`/src/shared/${entry}.js`);
      expect(sharedUrl(entry)).toBe(`/${`shared/${entry}`}.js`);
    }
  });
});
