import { describe, expect, it } from "vitest";
import { packageName } from "../src/index.ts";

describe("@tansuhq/sdk", () => {
  it("exports its package name", () => {
    expect(packageName).toBe("@tansuhq/sdk");
  });
});
