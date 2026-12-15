import { describe, expect, it } from "vitest";
import { checkSequence, MigrationError, sha256Hex } from "../src/migrations.ts";

const m = (id: string, sql = "SELECT 1;") => ({ id, sql });

function sequenceError(owner: string, ids: string[]): MigrationError {
  try {
    checkSequence({ owner, migrations: ids.map((id) => m(id)) });
  } catch (error) {
    if (error instanceof MigrationError) return error;
    throw error;
  }
  throw new Error("expected a MigrationError");
}

describe("sha256Hex", () => {
  it("hashes the UTF-8 bytes, as sha256sum does for the file", async () => {
    expect(await sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(await sha256Hex("CREATE TABLE t (id INTEGER);\n")).toBe(
      "cb7bba9473513daa6e6daf9337f9d5822cbc95cac71c944b6bf85958041038e1",
    );
    expect(await sha256Hex("é")).toBe("4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c");
  });
});

describe("checkSequence", () => {
  it("accepts an empty set and ids numbered from 0001 without gaps", () => {
    expect(() => checkSequence({ owner: "demo", migrations: [] })).not.toThrow();
    expect(() =>
      checkSequence({ owner: "demo", migrations: [m("0001_create_rows"), m("0002_add_index"), m("0003_x")] }),
    ).not.toThrow();
  });

  it("refuses a gap, naming the owner and the migration", () => {
    const error = sequenceError("demo", ["0001_a", "0003_c"]);
    expect(error.message).toBe("migrations: demo/0003_c: expected number 0002; numbers run from 0001 without gaps");
    expect(error.owner).toBe("demo");
    expect(error.migrationId).toBe("0003_c");
  });

  it("refuses a sequence that does not start at 0001, or is out of order", () => {
    expect(sequenceError("demo", ["0002_b"]).migrationId).toBe("0002_b");
    expect(sequenceError("demo", ["0002_b", "0001_a"]).migrationId).toBe("0002_b");
  });

  it("refuses an id that is not NNNN_description", () => {
    for (const id of ["1_a", "0001", "0001-a", "0001_A", "0001_a.sql", "0001__a", "abcd_a"]) {
      expect(sequenceError("demo", [id]).message, id).toBe(
        `migrations: demo/${id}: the id must be NNNN_description, in lower case`,
      );
    }
  });

  it("refuses an empty owner", () => {
    expect(sequenceError("", ["0001_a"]).message).toBe("migrations: an owner id is required");
  });
});
