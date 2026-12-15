import { describe, expect, it } from "vitest";
import { packageName } from "../src/index.ts";

describe("@tansuhq/adapter-node", () => {
  it("exports its package name", () => {
    expect(packageName).toBe("@tansuhq/adapter-node");
  });
});
