import { type FormBody, type HostApi, invalid, isId, type Refusal } from "@tansuhq/sdk";
import { asc, eq } from "drizzle-orm";
import { SheetError, type SheetProblem, type SheetWriter, spreadsheetId } from "./client.ts";
import { mirrorContent, type Total } from "./mirror-content.ts";
import { links, type Mirror, mirrors } from "./schema.ts";
import { sourceOf } from "./sync.ts";
import type { InTurn } from "./turns.ts";

// Copies Tansu's data into two tabs of the user's spreadsheet, one way (ADR
// 0008, mirror out). Tansu writes only to the tabs it added, which it knows
// by the numbers it chose, and never over a formula.

/** Why a copy wrote nothing, as the page says it (`google-sheets:problems.<code>`). */
export type MirrorProblem =
  | SheetProblem
  /** Another tab has the name of one Tansu needs to add. */
  | "tab_taken"
  /** Someone wrote a formula in one of Tansu's tabs. */
  | "formula"
  | "failed";
export type MirrorReport = {
  at: string;
  /** Set when nothing was written. */
  problem?: MirrorProblem;
  /** The totals left empty. */
  blank?: Total[];
};

type Api = Pick<HostApi, "db" | "contracts" | "clock" | "instance" | "logger" | "signal">;
export type ConnectWriter = (spreadsheetId: string) => SheetWriter;

/** Two numbers for two new tabs. Google refuses one that is taken, which is one chance in millions. */
function newTabs() {
  const [a = 0, b = 0] = crypto.getRandomValues(new Uint32Array(2)).map((n) => n >>> 1);
  return { expensesTab: a, monthsTab: a === b ? a ^ 1 : b };
}

async function digestOf(value: unknown): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function mirrorStore(api: Api, connect: ConnectWriter, inTurn: InTurn) {
  const { db } = api;
  const find = async (id: unknown): Promise<Mirror | undefined> =>
    isId(id) ? (await db.select().from(mirrors).where(eq(mirrors.id, id)).limit(1))[0] : undefined;

  type Written = Partial<Omit<Mirror, "report">> & { report: Omit<MirrorReport, "at"> };
  async function write(mirror: Mirror): Promise<Written> {
    const client = connect(mirror.spreadsheetId);
    const { title: spreadsheetTitle, tabs } = await client.open();
    const own = await db.select().from(links).where(eq(links.spreadsheetId, mirror.spreadsheetId));
    const { expenses, months, blank } = await mirrorContent(api, {
      sources: new Set(own.map(sourceOf)),
      datasets: new Set(own.map(({ mapping }) => mapping.dataset)),
    });
    const wanted = [
      ...(expenses ? [{ id: mirror.expensesTab, ...expenses }] : []),
      { id: mirror.monthsTab, ...months },
    ].map((tab) => ({ ...tab, there: tabs.find(({ id }) => id === tab.id) }));

    const digest = await digestOf([expenses, months]);
    const done = { spreadsheetTitle, digest, copiedAt: api.clock.now().toISOString(), report: { blank } };
    if (digest === mirror.digest && wanted.every(({ there }) => there)) return done;
    // Google compares the names of tabs without regard to case.
    const names = new Set(tabs.map(({ title }) => title.toLowerCase()));
    if (wanted.some(({ there, title }) => !there && names.has(title.toLowerCase())))
      return { report: { problem: "tab_taken" } };
    if (await client.hasFormula(wanted.flatMap(({ there }) => there?.title ?? [])))
      return { report: { problem: "formula" } };
    await client.write(wanted.map(({ there, ...tab }) => ({ ...tab, isNew: !there })));
    return done;
  }

  async function copy(mirror: Mirror): Promise<void> {
    const { report, ...changed } = await write(mirror).catch((error: Error): Written => {
      if (error instanceof SheetError) return { report: { problem: error.problem } };
      api.logger.error("sheet copy failed", { mirror: mirror.id, error });
      return { report: { problem: "failed" } };
    });
    await db
      .update(mirrors)
      .set({ ...changed, report: { at: api.clock.now().toISOString(), ...report } })
      .where(eq(mirrors.id, mirror.id));
    api.logger.info("sheet copied", { mirror: mirror.id, problem: report.problem ?? null });
  }
  const copyNow = (id: unknown) =>
    inTurn(async (): Promise<{ id: number } | Refusal> => {
      const mirror = await find(id);
      if (!mirror) return { refused: "missing" };
      await copy(mirror);
      return { id: mirror.id };
    });

  return {
    list: (): Promise<Mirror[]> => db.select().from(mirrors).orderBy(asc(mirrors.spreadsheetTitle), asc(mirrors.id)),

    /** Starts copying into a spreadsheet, at once and then with every sync. */
    async add({ url }: FormBody): Promise<{ id: number } | Refusal> {
      const id = typeof url === "string" ? spreadsheetId(url) : null;
      if (!id) return invalid("url", "google-sheets:errors.url");
      try {
        const { title } = await connect(id).open();
        const [added] = await db
          .insert(mirrors)
          .values({ spreadsheetId: id, spreadsheetTitle: title, ...newTabs() })
          .onConflictDoNothing()
          .returning({ id: mirrors.id });
        return added ? await copyNow(added.id) : invalid("url", "google-sheets:errors.mirrored");
      } catch (error) {
        if (error instanceof SheetError) return invalid("url", `google-sheets:problems.${error.problem}`);
        throw error;
      }
    },

    copy: ({ id }: FormBody) => copyNow(id),

    copyAll: (signal: AbortSignal) =>
      inTurn(async () => {
        for (const mirror of await db.select().from(mirrors).orderBy(asc(mirrors.id))) {
          if (signal.aborted) return;
          await copy(mirror);
        }
      }),

    /** Stops copying. The tabs stay as they are, because the user's formulas may read them. */
    remove: ({ id }: FormBody) =>
      inTurn(async (): Promise<{ id: number } | Refusal> => {
        const mirror = await find(id);
        if (!mirror) return { refused: "missing" };
        await db.delete(mirrors).where(eq(mirrors.id, mirror.id));
        return { id: mirror.id };
      }),
  };
}

export type MirrorStore = ReturnType<typeof mirrorStore>;
