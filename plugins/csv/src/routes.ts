import { IngestBatchSchema } from "@tansuhq/contracts";
import {
  type FormBody,
  type HostApi,
  invalidInput,
  type Refusal,
  type RouteContext,
  readBody,
  refuse,
} from "@tansuhq/sdk";
import type { DatasetId } from "@tansuhq/sdk/tabular";
import { available, type SourceStore } from "./sources.ts";

/** What the page needs to know of the instance to read a file. */
export type Setup = {
  /** The datasets a plugin of this instance takes. */
  datasets: DatasetId[];
  numberLocale: string;
  currency: string;
  currencyExponent: number;
};

/** The file never gets here: the page reads it, and sends the rows its mapping makes. */
export const csvRoutes =
  (api: Pick<HostApi, "contracts" | "instance">, store: SourceStore): Parameters<HostApi["routes"]>[0] =>
  (app) => {
    const answer =
      (write: (body: FormBody) => Promise<object>) =>
      async (c: RouteContext): Promise<Response> => {
        const result = await write(await readBody(c));
        return "refused" in result ? refuse(c, result as Refusal) : c.json(result);
      };

    app.get("/setup", (c) => {
      const { numberLocale, baseCurrency: currency, currencyExponent } = api.instance;
      return c.json({ datasets: available(api), numberLocale, currency, currencyExponent } satisfies Setup);
    });
    // Where a row in another plugin's table says it comes from: the file is gone, its import is here.
    app.get("/source", (c) => c.redirect("/p/csv/import"));
    app.get("/sources", async (c) => c.json({ rows: await store.list() }));
    app.post("/sources", answer(store.save));
    app.delete("/sources", answer(store.undo));
    app.post("/sources/release", answer(store.release));
    app.post("/sources/rows", async (c) => {
      const body = await readBody(c);
      const rows = IngestBatchSchema.shape.rows.safeParse(body.rows);
      if (!rows.success) return invalidInput(c, "rows is a list of at most 5000 rows, each with its externalId");
      return answer(() => store.write({ id: body.id, rows: rows.data }))(c);
    });
  };
