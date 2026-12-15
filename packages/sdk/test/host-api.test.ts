import { describe, expect, it } from "vitest";
import { definePlugin, type HostApi, isPluginDefinition } from "../src/host-api.ts";
import * as sdk from "../src/index.ts";

describe("definePlugin", () => {
  it("returns a frozen definition the core can recognise", async () => {
    const calls: string[] = [];
    const plugin = definePlugin({
      setup(api) {
        calls.push(api.plugin.id);
      },
    });
    expect(isPluginDefinition(plugin)).toBe(true);
    expect(Object.isFrozen(plugin)).toBe(true);
    await plugin.setup({ plugin: { id: "demo", version: "1.0.0" } } as HostApi);
    expect(calls).toEqual(["demo"]);
  });

  it("refuses a definition without setup, and recognises nothing else", () => {
    expect(() => definePlugin({} as never)).toThrow(TypeError);
    expect(isPluginDefinition({ setup() {} })).toBe(false);
    expect(isPluginDefinition(null)).toBe(false);
    expect(isPluginDefinition("plugin")).toBe(false);
  });

  it("is exported with the manifest schema and tables", () => {
    for (const name of ["definePlugin", "PluginManifestSchema", "tables", "ContractIdSchema"])
      expect(sdk).toHaveProperty(name);
  });
});
