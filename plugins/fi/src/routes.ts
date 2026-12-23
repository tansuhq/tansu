import { addMonths } from "@tansuhq/contracts";
import type { HostApi, RouteEnv } from "@tansuhq/sdk";
import type { Hono } from "hono";
import { answer } from "./answer.ts";
import { trajectoryLines } from "./lines.ts";

/** `GET simulation`: every figure of the page for the settings, with the query's parameters on top. Nothing is saved. */
export const fiRoutes =
  (api: Pick<HostApi, "config" | "contracts" | "clock" | "instance">) =>
  (app: Hono<RouteEnv>): void => {
    app.get("/simulation", async (c) => c.json(await answer(api, c.req.query())));

    // The Home widgets: the settings alone, and what the shell calls "no data"
    // while something is missing.
    app.get("/kpi/progress", async (c) => {
      const { kpis } = await answer(api, {});
      return c.json({ value: kpis?.progress ?? null, previous: kpis?.progressYearAgo ?? null });
    });
    app.get("/kpi/withdrawal", async (c) => c.json({ value: (await answer(api, {})).kpis?.withdrawal ?? null }));
    app.get("/kpi/runway", async (c) => {
      const { runway } = await answer(api, {});
      const last = runway?.at(-1);
      const before = last && runway?.find(({ month }) => month === addMonths(last.month, -12));
      return c.json({ value: last?.fixed ?? null, previous: before?.fixed ?? null });
    });
    app.get("/chart/trajectory", async (c) => {
      const { trajectory } = await answer(api, {});
      return c.json(trajectoryLines(trajectory ?? { months: [] }));
    });
  };
