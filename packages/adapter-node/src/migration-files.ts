import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Migration } from "@tansuhq/core";

/**
 * The `NNNN_description.sql` files of a migrations directory, in name order,
 * read as UTF-8 text. Numbering is checked by the runner (rule 13).
 */
export function readMigrations(dir: string): Migration[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .map((entry) => entry.name)
    .sort()
    .map((name) => ({ id: name.slice(0, -".sql".length), sql: readFileSync(join(dir, name), "utf8") }));
}
