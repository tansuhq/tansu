import type { HostApi, RouteEnv } from "@tansuhq/sdk";
import type { Hono } from "hono";
import { answer } from "./answer.ts";

/** `GET simulation`: every figure of the page for the settings, with the query's parameters on top. Nothing is saved. */
export const fiRoutes =
  (api: Pick<HostApi, "config" | "contracts" | "clock" | "instance">) =>
  (app: Hono<RouteEnv>): void => {
    app.get("/simulation", async (c) => c.json(await answer(api, c.req.query())));
  };
