import { describe, expect, it } from "vitest";
import * as core from "../src/index.ts";

describe("@tansuhq/core", () => {
  it("exports the configuration API", () => {
    for (const name of ["configFromEnvironment", "parseConfig", "resolveFileVariables", "LOG_LEVELS"]) {
      expect(core, name).toHaveProperty(name);
    }
  });
});
