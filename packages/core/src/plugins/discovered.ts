import type { Migration } from "../migrations.ts";

/**
 * A plugin package as a platform adapter found it, before the core has run
 * any of its code. Reading migrations and importing the entry are deferred
 * until the core has validated the manifest.
 */
export type DiscoveredPlugin = {
  /** Bundled in the image (a failure fails the boot) or installed under /data/plugins. */
  source: "standard" | "installed";
  /** Where it was found, for messages. */
  location: string;
  /** The parsed package.json; empty when it could not be read. */
  packageJson: Record<string, unknown>;
  /** Why package.json could not be read, or null. */
  packageError: string | null;
  /** The `NNNN_description.sql` files of `migrations`, a path the core has validated. */
  readMigrations(dir: string): Migration[];
  /** Imports the package's entry module and returns it. */
  importEntry(): Promise<Record<string, unknown>>;
};
