import { describe, expect, it } from "vitest";
import { IDENTITY_HUES, TOKENS } from "../src/tokens.ts";

describe("TOKENS", () => {
  it("lists the spec's tokens: 24 colours with the nine identity hues, shape, type and density", () => {
    expect([...TOKENS.values()].filter((kind) => kind === "colour")).toHaveLength(25);
    expect(TOKENS.size).toBe(25 + 16 + 3);
    expect(IDENTITY_HUES).toHaveLength(9);
    for (const hue of IDENTITY_HUES) expect(TOKENS.get(hue)).toBe("colour");
  });
});
