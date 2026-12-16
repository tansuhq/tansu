import { readFileSync } from "node:fs";
import { VERSION } from "@tansuhq/ui";
import { describe, expect, it } from "vitest";

// Here rather than in packages/ui, whose tests run without Node's types.
describe("@tansuhq/ui's VERSION", () => {
  it("is the version in its package.json, which custom pages' ui.sdk ranges are checked against", () => {
    const manifest = new URL("../../ui/package.json", import.meta.url);
    expect(VERSION).toBe(JSON.parse(readFileSync(manifest, "utf8")).version);
  });
});
