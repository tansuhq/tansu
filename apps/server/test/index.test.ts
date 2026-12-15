import { describe, expect, it } from "vitest";
import * as server from "../src/index.ts";

describe("server", () => {
  it("exports the boot steps written so far", () => {
    for (const name of ["boot", "createServer", "inlineScriptHashes", "loadConfigOrExit", "superviseServer"]) {
      expect(server, name).toHaveProperty(name);
    }
  });
});
