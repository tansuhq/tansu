import { describe, expect, it } from "vitest";
import { packageName } from "../src/index.ts";

describe("@tansuhq/ui", () => {
  it("exports its package name", () => {
    expect(packageName).toBe("@tansuhq/ui");
  });
});
