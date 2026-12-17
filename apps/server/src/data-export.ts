import { crc32, deflateRawSync } from "node:zlib";
import { type ApiEnv, errorBody, type LoadedPlugin, requireRole, type Upload } from "@tansuhq/core";
import { checkPluginExport, type ImportResult, type PluginExport, runExport, runImport, toCsv } from "@tansuhq/sdk";
import type { Hono } from "hono";

// The instance's data export (M2-11): every plugin's `api.exportData`
// tables in one zip, each as CSV or JSON, plus one JSON file per plugin
// that its `api.importData` takes back.

export const IMPORT_UPLOAD: Upload = {
  path: "/api/_tansu/import",
  type: "application/json",
  maxBytes: 64 * 1024 * 1024,
};
export const EXPORT_TIMEOUT_MS = 60_000;

export type ZipEntry = { name: string; data: Uint8Array };

/** MS-DOS time and date, as a zip entry stores them: local time is not known here, so UTC. */
function dosTime(at: Date): { time: number; date: number } {
  return {
    time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2),
    date: ((at.getUTCFullYear() - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
  };
}

/** A zip archive (deflate, UTF-8 names, no zip64: an export stays far below 4 GiB). */
export function zip(entries: readonly ZipEntry[], at: Date): Uint8Array {
  const { time, date } = dosTime(at);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const data = deflateRawSync(entry.data);
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // made by
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const text = (value: string) => new TextEncoder().encode(value);
const json = (value: unknown) => text(`${JSON.stringify(value, null, 2)}\n`);

/** The zip's files for one plugin's export: each table in its format, and the whole as `<id>.json`. */
export function exportEntries(data: PluginExport): ZipEntry[] {
  return [
    ...data.tables.map((table) =>
      table.format === "csv"
        ? { name: `${data.plugin}/${table.name}.csv`, data: text(toCsv(table.rows)) }
        : { name: `${data.plugin}/${table.name}.json`, data: json(table.data) },
    ),
    { name: `${data.plugin}.json`, data: json(data) },
  ];
}

function withTimeout<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }),
  ]);
}

const errorName = (error: unknown) => (error instanceof Error ? error.name : "Error");
const stamp = (at: Date) =>
  at
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

const isCount = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isImportResult = (value: unknown): value is ImportResult =>
  typeof value === "object" &&
  value !== null &&
  ["inserted", "updated", "skipped"].every((key) => isCount((value as Record<string, unknown>)[key]));

/**
 * The admin's routes: GET /_tansu/export answers the zip; POST /_tansu/import
 * takes one plugin's JSON export, takes a backup, and hands it to that
 * plugin's import.
 */
export function dataExportRoutes(
  api: Hono<ApiEnv>,
  options: {
    plugins: () => readonly LoadedPlugin[];
    backup: () => Promise<string>;
    log: (line: string) => void;
    now?: () => Date;
    timeoutMs?: number;
  },
): void {
  const now = options.now ?? (() => new Date());
  const timeoutMs = options.timeoutMs ?? EXPORT_TIMEOUT_MS;
  const ready = () =>
    options.plugins().filter((plugin) => plugin.state === "ready" && plugin.pluginId && plugin.version);

  api.get("/_tansu/export", requireRole("admin"), async (c) => {
    const at = now();
    const entries: ZipEntry[] = [];
    const failed: { plugin: string; error: string }[] = [];
    for (const plugin of ready()) {
      const exporter = plugin.registrations?.exporter;
      if (!exporter) continue;
      const id = plugin.pluginId as string;
      try {
        const signal = AbortSignal.timeout(timeoutMs);
        const data = await withTimeout(
          runExport(exporter, { id, version: plugin.version as string }, { signal, now: at }),
          signal,
        );
        entries.push(...exportEntries(data));
      } catch (error) {
        failed.push({ plugin: id, error: errorName(error) });
        options.log(
          JSON.stringify({ level: "error", message: "plugin export failed", plugin: id, error: errorName(error) }),
        );
      }
    }
    if (failed.length) entries.push({ name: "errors.json", data: json(failed) });
    const body = zip(entries, at);
    return c.body(body as Uint8Array<ArrayBuffer>, 200, {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="tansu-export-${stamp(at)}.zip"`,
      "cache-control": "no-store",
    });
  });

  api.post("/_tansu/import", requireRole("admin"), async (c) => {
    const body = await c.req.json().catch(() => undefined);
    const checked = checkPluginExport(body);
    if (!checked.ok)
      return c.json(
        { error: { code: "validation", message: "the file is not a plugin export", fields: checked.fields } },
        422,
      );
    const id = checked.data.plugin;
    const plugin = ready().find((candidate) => candidate.pluginId === id);
    const importer = plugin?.registrations?.importer;
    if (!importer) return c.json(errorBody("not_importable", `no running plugin ${id} takes imports`), 404);
    let backup: string;
    try {
      backup = await options.backup();
    } catch {
      return c.json(errorBody("backup_failed", "the backup before the import failed; nothing changed"), 500);
    }
    try {
      const result = await runImport(importer, id, checked.data, { signal: AbortSignal.timeout(timeoutMs) });
      if (!isImportResult(result)) throw new TypeError("the import returned no counts");
      options.log(JSON.stringify({ level: "info", message: "plugin data imported", plugin: id, ...result }));
      return c.json({ plugin: id, result, backup: backup.split(/[\\/]/).at(-1) });
    } catch (error) {
      options.log(
        JSON.stringify({ level: "error", message: "plugin import failed", plugin: id, error: errorName(error) }),
      );
      return c.json(errorBody("import_failed", `${id} could not import the file; the backup before it is kept`), 500);
    }
  });
}
