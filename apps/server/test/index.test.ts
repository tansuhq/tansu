import { describe, expect, it } from "vitest";
import * as server from "../src/index.ts";

describe("server", () => {
  it("exports the boot steps written so far", () => {
    expect(server).toHaveProperty("loadConfigOrExit");
  });
});
