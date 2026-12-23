import type { ReleaseResult } from "@tansuhq/contracts";
import { type FormBody, type HostApi, invalid, isId, nameKey, type Refusal } from "@tansuhq/sdk";
import { isBlank, MappingSchema } from "@tansuhq/sdk/tabular";
import { asc, eq } from "drizzle-orm";
import { behind } from "./batches.ts";
import { SheetError, sheetUrl, spreadsheetId } from "./client.ts";
import { type Link, links, mirrors } from "./schema.ts";
import { type Connect, keeperOf, monthTabs, sourceOf, syncLinks } from "./sync.ts";
import type { InTurn } from "./turns.ts";

// The tabs the user connected. A link's name and its kind of data never
// change, because the rows already written are known by them.

export const MAX_NAME = 100;
/** Rows the page gets to map: enough to see what is in them. */
const SAMPLE_ROWS = 1000;
/** Month tabs looked at for one to map: the next months may be there already, still empty. */
const SAMPLE_TABS = 12;

type Api = Pick<HostApi, "db" | "contracts" | "clock" | "instance" | "logger" | "signal">;
const MISSING: Refusal = { refused: "missing" };
const problem = (code: string) => invalid("sheet", `google-sheets:problems.${code}`);

/** `alone` keeps a sync on request from crossing the hourly one, a removal or a copy. */
export function linkStore(api: Api, connect: Connect, alone: InTurn) {
  const { db } = api;
  const find = async (id: unknown): Promise<Link | undefined> =>
    isId(id) ? (await db.select().from(links).where(eq(links.id, id)).limit(1))[0] : undefined;

  /** Runs `ask` on the sheet, and turns what goes wrong into a refusal. */
  const onSheet = async <T extends object>(ask: () => Promise<T | Refusal>): Promise<T | Refusal> => {
    try {
      return await ask();
    } catch (error) {
      if (error instanceof SheetError) return problem(error.problem);
      throw error;
    }
  };

  /** The spreadsheet without the tabs Tansu writes: reading its own copy would add every row again. */
  const openForReading = async (id: string) => {
    const { title, tabs } = await connect(id).open();
    const own = await db.select().from(mirrors).where(eq(mirrors.spreadsheetId, id));
    return { title, tabs: tabs.filter((tab) => !own.some((m) => m.expensesTab === tab.id || m.monthsTab === tab.id)) };
  };

  const readMapping = (body: FormBody) => {
    const parsed = MappingSchema.safeParse(body.mapping);
    if (!parsed.success) return invalid("mapping", "google-sheets:errors.mapping");
    return keeperOf(api, parsed.data.dataset) ? { mapping: parsed.data } : problem("no_plugin");
  };
  const sync = (id: number) =>
    alone(async () => {
      const link = await find(id);
      if (!link) return MISSING;
      await syncLinks(api, connect, [link], api.signal);
      return { id };
    });

  return {
    list: (): Promise<Link[]> => db.select().from(links).orderBy(asc(links.name), asc(links.id)),

    /** The spreadsheet a link from the browser is about, and its tabs. */
    open: ({ url }: FormBody) =>
      onSheet(async () => {
        const id = typeof url === "string" ? spreadsheetId(url) : null;
        if (!id) return invalid("url", "google-sheets:errors.url");
        return { spreadsheetId: id, ...(await openForReading(id)) };
      }),

    /** The first rows of a tab, for the wizard; without a tab, of the last month's that is not empty. */
    table: ({ spreadsheetId: given, tab }: FormBody) =>
      onSheet(async () => {
        const id = typeof given === "string" ? spreadsheetId(given) : null;
        if (!id || (tab !== null && typeof tab !== "string")) return invalid("url", "google-sheets:errors.url");
        const client = connect(id);
        const titles =
          tab === null
            ? monthTabs((await client.open()).tabs)
                .map(({ title }) => title)
                .slice(-SAMPLE_TABS)
            : [tab];
        if (titles.length === 0) return problem("no_month_tabs");
        const tables = await client.read(titles);
        const last = Math.max(
          0,
          tables.findLastIndex((rows) => !rows.every((row) => row.every(isBlank))),
        );
        const rows = tables[last] ?? [];
        return { tab: titles[last], rows: rows.slice(0, SAMPLE_ROWS), total: rows.length };
      }),

    /** Connects a tab, or with `tabId` null every one named as a month, and reads it for the first time. */
    add: (body: FormBody) =>
      onSheet(async () => {
        const read = readMapping(body);
        if ("refused" in read) return read;
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (name === "" || name.length > MAX_NAME) return invalid("name", "google-sheets:errors.name");
        const id = typeof body.spreadsheetId === "string" ? spreadsheetId(body.spreadsheetId) : null;
        if (!id) return invalid("url", "google-sheets:errors.url");
        const { title, tabs } = await openForReading(id);
        const months = body.tabId === null;
        const tab = months ? { id: null, title: "" } : tabs.find((each) => each.id === body.tabId);
        if (!tab) return problem("no_tab");
        if (months && monthTabs(tabs).length === 0) return problem("no_month_tabs");
        const [added] = await db
          .insert(links)
          .values({
            ...read,
            name,
            nameKey: nameKey(name),
            spreadsheetId: id,
            spreadsheetTitle: title,
            tabId: tab.id,
            tabTitle: tab.title,
          })
          .onConflictDoNothing()
          .returning({ id: links.id });
        return added ? sync(added.id) : invalid("name", "google-sheets:errors.nameTaken");
      }),

    /** Reads a tab another way from now on: the next snapshot replaces its rows. Or pauses it, or goes on. */
    async change(body: FormBody): Promise<{ id: number } | Refusal> {
      const link = await find(body.id);
      if (!link) return MISSING;
      if (typeof body.paused === "boolean") {
        await db.update(links).set({ paused: body.paused }).where(eq(links.id, link.id));
        return { id: link.id };
      }
      const read = readMapping(body);
      if ("refused" in read) return read;
      if (read.mapping.dataset !== link.mapping.dataset) return invalid("mapping", "google-sheets:errors.dataset");
      await db.update(links).set(read).where(eq(links.id, link.id));
      return sync(link.id);
    },

    async sync({ id }: FormBody): Promise<{ id: number } | Refusal> {
      return isId(id) ? sync(id) : MISSING;
    },

    /** Every link that is not paused, as the schedule does. */
    syncAll: (signal: AbortSignal) =>
      alone(async () => {
        const due = await db.select().from(links).where(eq(links.paused, false)).orderBy(asc(links.id));
        await syncLinks(api, connect, due, signal);
      }),

    /** Forgets a tab, and deletes the rows that came from it. The sheet stays as it is. */
    remove: ({ id }: FormBody) =>
      alone(async (): Promise<{ deleted: number } | Refusal> => {
        const link = await find(id);
        if (!link) return MISSING;
        const keeper = keeperOf(api, link.mapping.dataset);
        if (!keeper) return problem("no_plugin");
        const { deleted } = await keeper.ingest({ source: sourceOf(link), mode: "snapshot", rows: [] });
        await db.delete(links).where(eq(links.id, link.id));
        return { deleted };
      }),

    /**
     * Leaves a sheet behind: one last sync, then its rows are the user's and
     * the link goes. `left` is how many rows the user knows will not come;
     * with more than that, or a sync that wrote nothing, nothing is handed
     * over and the link stays.
     */
    release: ({ id, left }: FormBody) =>
      alone(async (): Promise<ReleaseResult | Refusal> => {
        const before = await find(id);
        if (!before) return MISSING;
        await syncLinks(api, connect, [before], api.signal);
        const link = await find(id);
        const keeper = keeperOf(api, before.mapping.dataset);
        if (!link?.report || link.report.problem || !keeper) return invalid("sheet", "google-sheets:errors.lastSync");
        if (behind(link.report) > (typeof left === "number" ? left : 0))
          return invalid("sheet", "google-sheets:errors.leftRows");
        // Once released, another sync would write the rows again: were the server to stop here, the schedule must not.
        const pause = (paused: boolean) => db.update(links).set({ paused }).where(eq(links.id, link.id));
        await pause(true);
        try {
          const released = await keeper.release({ source: sourceOf(link) });
          await db.delete(links).where(eq(links.id, link.id));
          return released;
        } catch (error) {
          await pause(link.paused);
          throw error;
        }
      }),

    /** Where the rows of a source are written: its tab, in the sheet. */
    async urlOf(name: string): Promise<string | null> {
      const [link] = await db
        .select()
        .from(links)
        .where(eq(links.nameKey, nameKey(name)))
        .limit(1);
      return link ? sheetUrl(link.spreadsheetId, link.tabId ?? undefined) : null;
    },
  };
}

export type LinkStore = ReturnType<typeof linkStore>;
