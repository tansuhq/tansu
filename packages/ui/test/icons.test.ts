import { Circle, House } from "lucide-react";
import { describe, expect, it } from "vitest";
import { ICON_NAMES, iconFor, isIconName } from "../src/icons.ts";

describe("icons", () => {
  it("names every icon in kebab case, as the manifest schema requires", () => {
    for (const name of ICON_NAMES) expect(name).toMatch(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/);
    expect(ICON_NAMES).toContain("home");
    expect(ICON_NAMES).toContain("settings");
  });

  it("resolves a known name and falls back to a circle for an unknown one", () => {
    expect(iconFor("home")).toBe(House);
    expect(iconFor("no-such-icon")).toBe(Circle);
    expect(iconFor("toString")).toBe(Circle);
  });

  it("tells names in the set from names outside it", () => {
    expect(isIconName("target")).toBe(true);
    expect(isIconName("constructor")).toBe(false);
  });
});
