import { secretFields } from "@tansuhq/sdk";
import type { ConfigSchemas } from "./plugin-config.ts";

// Write-only plugin secrets (M2-14) stay out of the log: every line the
// server writes passes through one redactor that knows each plugin's current
// secret values, whoever wrote the line (the core, a plugin's logger, an
// error message) and however it got there.

export const REDACTED = "[secret]";
/** Shorter values are not credentials; replacing them would garble every line. */
export const MIN_REDACTED_LENGTH = 4;

export type Redactor = {
  redact(line: string): string;
  /** Replaces what is hidden for one plugin: the values of its secret fields in `config`. */
  update(pluginId: string, schema: { properties: Record<string, unknown> } | undefined, config: unknown): void;
};

export function createRedactor(): Redactor {
  const byPlugin = new Map<string, string[]>();
  let needles: string[] = [];
  return {
    redact(line) {
      let out = line;
      for (const needle of needles) out = out.replaceAll(needle, REDACTED);
      return out;
    },
    update(pluginId, schema, config) {
      const values =
        schema && typeof config === "object" && config !== null
          ? secretFields(schema as never).flatMap((name) => {
              const value = (config as Record<string, unknown>)[name];
              return typeof value === "string" && value.length >= MIN_REDACTED_LENGTH
                ? // As written, and as JSON escapes it inside a log line.
                  [value, JSON.stringify(value).slice(1, -1)]
                : [];
            })
          : [];
      byPlugin.set(pluginId, values);
      // Longest first, so a secret that contains another goes whole.
      needles = [...new Set([...byPlugin.values()].flat())].sort((a, b) => b.length - a.length);
    },
  };
}

/** Points the redactor at every plugin's stored secrets, from the schemas the server read. */
export function redactStoredSecrets(
  redactor: Redactor,
  schemas: ConfigSchemas,
  configs: ReadonlyMap<string, unknown>,
): void {
  for (const [id, entry] of schemas) if (entry.ok) redactor.update(id, entry.schema, configs.get(id));
}
