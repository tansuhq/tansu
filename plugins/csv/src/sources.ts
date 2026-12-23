import type { IngestResult, ReleaseResult } from "@tansuhq/contracts";
import { type FormBody, type HostApi, invalid, isId, nameKey, type Refusal } from "@tansuhq/sdk";
import { DATASET_IDS, type DatasetId, datasetOf, type Mapping, MappingSchema } from "@tansuhq/sdk/tabular";
import { asc, eq, sql } from "drizzle-orm";
import { sources } from "./schema.ts";

// An import is a source the user named: `csv:<name>` in the contracts. The
// name and the dataset never change, because the rows already written are
// known by them; the next file of the same bank goes to the same import, and
// the rows it repeats are recognised.

export const MAX_NAME = 100;
export const MAX_FILE_NAME = 255;

export type Source = {
  id: number;
  name: string;
  mapping: Mapping;
  fileName: string;
  importedAt: string;
  rowCount: number;
};

/** The ingestion client of the plugin that keeps a dataset. */
type Client = {
  ingest(batch: { source: string; mode: "upsert" | "snapshot"; rows: unknown[] }): Promise<IngestResult>;
  release(query: { source: string }): Promise<ReleaseResult>;
};
type Api = Pick<HostApi, "db" | "contracts" | "clock">;

/** Nobody keeps this kind of data: its plugin is missing or switched off. */
const NO_PLUGIN = invalid("dataset", "csv:errors.noPlugin");
const MISSING: Refusal = { refused: "missing" };

const clientOf = ({ contracts }: Pick<Api, "contracts">, dataset: DatasetId) =>
  contracts.get(datasetOf(dataset).contract) as Client | null;

/** The datasets some plugin takes, on this instance. */
export const available = (api: Pick<Api, "contracts">): DatasetId[] =>
  DATASET_IDS.filter((id) => clientOf(api, id) !== null);

const sourceOf = ({ name }: Pick<Source, "name">) => `csv:${name}`;

export function sourceStore(api: Api) {
  const { db, clock } = api;
  const find = async (id: unknown): Promise<Source | undefined> =>
    isId(id) ? (await db.select().from(sources).where(eq(sources.id, id)).limit(1))[0] : undefined;
  const drop = (id: number) => db.delete(sources).where(eq(sources.id, id));

  /** A source and the plugin that keeps its rows, or why there is none. */
  const reach = async (id: unknown) => {
    const source = await find(id);
    if (!source) return MISSING;
    const client = clientOf(api, source.mapping.dataset);
    return client ? { source, client } : NO_PLUGIN;
  };

  return {
    list: (): Promise<Source[]> =>
      db
        .select({
          id: sources.id,
          name: sources.name,
          mapping: sources.mapping,
          fileName: sources.fileName,
          importedAt: sources.importedAt,
          rowCount: sources.rowCount,
        })
        .from(sources)
        .orderBy(asc(sources.name), asc(sources.id)),

    /** Keeps how a file is read, before its rows: a new import, or with `id` the next file of one. */
    async save(body: FormBody): Promise<{ id: number } | Refusal> {
      const parsed = MappingSchema.safeParse(body.mapping);
      if (!parsed.success) return invalid("mapping", "csv:errors.mapping");
      const mapping = parsed.data;
      if (!clientOf(api, mapping.dataset)) return NO_PLUGIN;
      const last = {
        mapping,
        fileName: typeof body.fileName === "string" ? body.fileName.slice(0, MAX_FILE_NAME) : "",
        importedAt: clock.now().toISOString(),
      };
      if (body.id !== undefined) {
        const source = await find(body.id);
        if (!source) return MISSING;
        if (source.mapping.dataset !== mapping.dataset) return invalid("dataset", "csv:errors.dataset");
        await db.update(sources).set(last).where(eq(sources.id, source.id));
        return { id: source.id };
      }
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (name === "" || name.length > MAX_NAME) return invalid("name", "csv:errors.name");
      const [added] = await db
        .insert(sources)
        .values({ ...last, name, nameKey: nameKey(name) })
        .onConflictDoNothing()
        .returning({ id: sources.id });
      return added ?? invalid("name", "csv:errors.nameTaken");
    },

    /** Hands a batch of mapped rows to their plugin, which checks each one again. */
    async write({ id, rows }: FormBody): Promise<IngestResult | Refusal> {
      const reached = await reach(id);
      if ("refused" in reached) return reached;
      const { source, client } = reached;
      const result = await client.ingest({ source: sourceOf(source), mode: "upsert", rows: rows as unknown[] });
      if (result.inserted > 0)
        await db
          .update(sources)
          .set({ rowCount: sql`${sources.rowCount} + ${result.inserted}` })
          .where(eq(sources.id, source.id));
      return result;
    },

    /** Undoes an import: all the rows it wrote are deleted, from every file. */
    async undo({ id }: FormBody): Promise<{ deleted: number } | Refusal> {
      const reached = await reach(id);
      if ("refused" in reached) return reached;
      const { source, client } = reached;
      const { deleted } = await client.ingest({ source: sourceOf(source), mode: "snapshot", rows: [] });
      await drop(source.id);
      return { deleted };
    },

    /** Makes an import's rows the user's own, and forgets where they came from. */
    async release({ id }: FormBody): Promise<ReleaseResult | Refusal> {
      const reached = await reach(id);
      if ("refused" in reached) return reached;
      const { source, client } = reached;
      const result = await client.release({ source: sourceOf(source) });
      await drop(source.id);
      return result;
    },
  };
}

export type SourceStore = ReturnType<typeof sourceStore>;
