import { describe, expect, it } from "vitest";
import * as adapter from "../src/index.ts";

describe("@tansuhq/adapter-node", () => {
  it("exports the SQLite adapter", () => {
    expect(adapter).toHaveProperty("openDatabase");
    expect(adapter.BUSY_TIMEOUT_MS).toBe(5000);
  });
});
