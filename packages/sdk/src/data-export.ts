// A plugin's data export and import (M2-11; docs/plugin-api.md, Export and
// import). `api.exportData` hands the core a list of tables; the core writes
// each as CSV or JSON in the instance's export zip, and all of them in one
// JSON file per plugin that `api.importData` takes back. Shared by the core
// and the test harness, so both check the same way.

/** One CSV cell: a string, a number, a boolean or empty. */
export type CsvValue = string | number | boolean | null;

export type ExportTable =
  | { name: string; format: "csv"; rows: readonly Readonly<Record<string, CsvValue>>[] }
  | { name: string; format: "json"; data: unknown };

/** The file a plugin's export becomes, and the one its import takes. */
export type PluginExport = {
  format: "tansu-plugin-export";
  version: 1;
  plugin: string;
  pluginVersion: string;
  exportedAt: string;
  tables: ExportTable[];
};

export type ImportResult = { inserted: number; updated: number; skipped: number };

export type ExportHandler = (context: {
  signal: AbortSignal;
}) => readonly ExportTable[] | Promise<readonly ExportTable[]>;
export type ImportHandler = (
  data: PluginExport,
  context: { signal: AbortSignal },
) => ImportResult | Promise<ImportResult>;

const TABLE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const isCsvValue = (value: unknown): value is CsvValue =>
  value === null ||
  typeof value === "string" ||
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value));

/** The tables an export handler returned, checked; throws with the plugin id on the first problem. */
export function checkExportTables(pluginId: string, value: unknown): ExportTable[] {
  if (!Array.isArray(value)) throw new TypeError(`${pluginId}: exportData must return a list of tables`);
  const seen = new Set<string>();
  return value.map((table: unknown, index) => {
    const { name, format, rows, data } = (typeof table === "object" && table !== null ? table : {}) as Record<
      string,
      unknown
    >;
    const where = `${pluginId}: export table ${typeof name === "string" ? name : `#${index}`}`;
    if (typeof name !== "string" || !TABLE_NAME.test(name))
      throw new TypeError(`${where}: the name must be 1 to 64 of a-z, 0-9, _ and -`);
    if (seen.has(name)) throw new TypeError(`${where}: the name is used twice`);
    seen.add(name);
    if (format === "json") {
      if (data === undefined) throw new TypeError(`${where}: a json table needs data`);
      return { name, format, data: JSON.parse(JSON.stringify(data)) as unknown };
    }
    if (format !== "csv") throw new TypeError(`${where}: the format must be csv or json`);
    if (!Array.isArray(rows)) throw new TypeError(`${where}: a csv table needs rows`);
    for (const row of rows) {
      if (typeof row !== "object" || row === null || Array.isArray(row))
        throw new TypeError(`${where}: every row must be an object`);
      for (const cell of Object.values(row))
        if (!isCsvValue(cell)) throw new TypeError(`${where}: a csv cell must be a string, number, boolean or null`);
    }
    return { name, format, rows: rows as Record<string, CsvValue>[] };
  });
}

/** Whether a parsed body is a plugin export; the fields that are not, for a 422. */
export function checkPluginExport(
  value: unknown,
): { ok: true; data: PluginExport } | { ok: false; fields: Record<string, string> } {
  const body = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  if (body.format !== "tansu-plugin-export") fields.format = "invalid";
  if (body.version !== 1) fields.version = "invalid";
  if (typeof body.plugin !== "string" || body.plugin === "") fields.plugin = "invalid";
  if (typeof body.pluginVersion !== "string") fields.pluginVersion = "invalid";
  if (typeof body.exportedAt !== "string") fields.exportedAt = "invalid";
  let tables: ExportTable[] = [];
  try {
    tables = checkExportTables(String(body.plugin), body.tables);
  } catch {
    fields.tables = "invalid";
  }
  if (Object.keys(fields).length) return { ok: false, fields };
  return { ok: true, data: { ...(body as PluginExport), tables } };
}

// A cell a spreadsheet would run as a formula starts with one of these
// (OWASP, CSV injection); a quote in front makes it text.
const FORMULA = /^[=+\-@\t\r]/;

function cell(value: CsvValue | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value !== "string") return String(value);
  const text = FORMULA.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * RFC 4180 CSV with CRLF line ends: a header of every key in the order the
 * rows first use them, then one line per row. Strings that a spreadsheet
 * would read as a formula get a leading quote; numbers stay numbers.
 */
export function toCsv(rows: readonly Readonly<Record<string, CsvValue>>[]): string {
  const columns: string[] = [];
  for (const row of rows) for (const key of Object.keys(row)) if (!columns.includes(key)) columns.push(key);
  const lines = [columns.map((column) => cell(column)).join(",")];
  for (const row of rows) lines.push(columns.map((column) => cell(row[column])).join(","));
  return `${lines.join("\r\n")}\r\n`;
}

/** Runs a plugin's export handler and wraps its checked tables in the file its import takes back. */
export async function runExport(
  handler: ExportHandler,
  plugin: { id: string; version: string },
  context: { signal: AbortSignal; now: Date },
): Promise<PluginExport> {
  const tables = checkExportTables(plugin.id, await handler({ signal: context.signal }));
  return {
    format: "tansu-plugin-export",
    version: 1,
    plugin: plugin.id,
    pluginVersion: plugin.version,
    exportedAt: context.now.toISOString(),
    tables,
  };
}

export class ImportRefusedError extends Error {
  readonly code: "validation" | "wrong_plugin";
  readonly fields: Record<string, string> | undefined;
  // No parameter properties: Node runs SDK sources with type stripping only.
  constructor(code: "validation" | "wrong_plugin", message: string, fields?: Record<string, string>) {
    super(message);
    this.name = "ImportRefusedError";
    this.code = code;
    this.fields = fields;
  }
}

/** Checks `value` as this plugin's export and hands it to its import handler; refuses another plugin's file. */
export async function runImport(
  handler: ImportHandler,
  pluginId: string,
  value: unknown,
  context: { signal: AbortSignal },
): Promise<ImportResult> {
  const checked = checkPluginExport(value);
  if (!checked.ok) throw new ImportRefusedError("validation", "the file is not a plugin export", checked.fields);
  if (checked.data.plugin !== pluginId)
    throw new ImportRefusedError("wrong_plugin", `the file is ${checked.data.plugin}'s export, not ${pluginId}'s`);
  return handler(checked.data, { signal: context.signal });
}
