import { type FormBody, type HostApi, type Refusal, type RouteContext, readBody, refuse } from "@tansuhq/sdk";
import type { DatasetId } from "@tansuhq/sdk/tabular";
import type { BridgeStore } from "./bridges.ts";
import type { LinkStore } from "./links.ts";
import type { MirrorStore } from "./mirrors.ts";
import { available } from "./sync.ts";

/** What the page needs to know of the instance. */
export type Setup = {
  /** The address to share a sheet with; null until an admin gives the plugin a key. */
  account: string | null;
  /** The datasets a plugin of this instance takes. */
  datasets: DatasetId[];
  numberLocale: string;
  currency: string;
  currencyExponent: number;
};

export const sheetRoutes =
  (
    api: Pick<HostApi, "contracts" | "instance">,
    store: LinkStore,
    mirrors: MirrorStore,
    bridges: BridgeStore,
    account: () => string | null,
  ): Parameters<HostApi["routes"]>[0] =>
  (app) => {
    const answer =
      (work: (body: FormBody) => Promise<object>) =>
      async (c: RouteContext): Promise<Response> => {
        const result = await work(await readBody(c));
        return "refused" in result ? refuse(c, result as Refusal) : c.json(result);
      };

    app.get("/setup", (c) => {
      const { numberLocale, baseCurrency: currency, currencyExponent } = api.instance;
      return c.json({
        account: account(),
        datasets: available(api),
        numberLocale,
        currency,
        currencyExponent,
      } satisfies Setup);
    });
    app.post("/open", answer(store.open));
    app.post("/table", answer(store.table));
    app.get("/links", async (c) => c.json({ rows: await store.list() }));
    app.post("/links", answer(store.add));
    app.patch("/links", answer(store.change));
    app.delete("/links", answer(store.remove));
    app.post("/links/sync", answer(store.sync));
    app.post("/links/release", answer(store.release));
    app.get("/mirrors", async (c) => c.json({ rows: await mirrors.list() }));
    app.post("/mirrors", answer(mirrors.add));
    app.delete("/mirrors", answer(mirrors.remove));
    app.post("/mirrors/copy", answer(mirrors.copy));
    app.get("/bridges", async (c) => c.json({ rows: await bridges.list() }));
    app.post("/bridges", answer(bridges.add));
    app.patch("/bridges", answer(bridges.publish));
    app.delete("/bridges", answer(bridges.remove));
    // Where a row in another plugin's table says it comes from.
    app.get("/source", async (c) =>
      c.redirect((await store.urlOf(c.req.query("name") ?? "")) ?? "/p/google-sheets/sheets"),
    );
  };
