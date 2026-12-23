import { integer, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { definePlugin } from "../../../../../src/host-api.ts";
import { ToolRefusedError } from "../../../../../src/mcp.ts";
import { tables } from "../../../../../src/tables.ts";

// A synthetic plugin for the harness tests: a log of tide heights per harbour.

const table = tables("tide-log");
export const entries = table("entries", {
  id: integer().primaryKey(),
  harbour: text().notNull(),
  day: text().notNull(),
  heightCm: integer("height_cm").notNull(),
  version: integer().notNull().default(1),
});

type TideTables = { high(input: { harbour: string; day: string }): Promise<{ heightCm: number }> };

export default definePlugin({
  setup(api) {
    const seen: string[] = [];
    api.provide("tide-log@1", {
      count: async ({ harbour }: { harbour: string }) => {
        const rows = await api.db.select().from(entries);
        return { count: rows.filter((row) => row.harbour === harbour).length };
      },
    });
    api.on("contract.changed", ({ contractId, months }) => {
      seen.push(`${contractId}:${(months ?? []).join(",")}`);
    });
    api.on("config.changed", ({ config }) => {
      api.logger.info("config changed", { keys: Object.keys(config).length });
    });
    api.schedule("daily-log", { every: "day", at: "06:00" }, async ({ now }) => {
      api.logger.info("daily run", { at: now.toISOString() });
    });
    api.mcpTool({
      name: "tides",
      description: "The number of tides logged for one harbour.",
      input: z.strictObject({ harbour: z.string().min(1) }),
      run: async ({ harbour }) => {
        const rows = (await api.db.select().from(entries)).filter((row) => row.harbour === harbour);
        if (!rows.length) throw new ToolRefusedError(`no harbour named ${harbour}`);
        return { harbour, tides: rows.length };
      },
    });
    api.routes((app) => {
      app.get("/entries", async (c) => c.json({ entries: await api.db.select().from(entries), seen }));
      app.post("/entries", async (c) => {
        const { harbour } = await c.req.json<{ harbour: string }>();
        const tides = api.contracts.get("tide-tables@1") as TideTables;
        const { heightCm } = await tides.high({ harbour, day: api.clock.today() });
        await api.db.insert(entries).values({ harbour, day: api.clock.today(), heightCm });
        api.emit("contract.changed", { contractId: "tide-log@1", months: [api.clock.month()] });
        return c.json({ heightCm, moon: api.contracts.get("moon-phase@1") === null }, 201);
      });
      app.get("/whoami", (c) => c.json(c.get("user")));
    });
  },
});
