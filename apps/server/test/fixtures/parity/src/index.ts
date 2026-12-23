import { definePlugin, requireRole } from "@tansuhq/sdk";
import { sql } from "drizzle-orm";
import { z } from "zod";

// The plugin that goes through both hosts in harness-parity.test.ts: a bit
// of every registration, routes at each role rule, and calls across a
// contract that can fail on either side.

type Parts = { parts(input: { of: string }): Promise<{ result: string[] }[]> };
type Source = { read(input: { key: unknown }): Promise<{ value: number }> };

export default definePlugin({
  setup(api) {
    api.provide("parity-count@1", { count: ({ month }: { month: string }) => ({ total: month.length }) });
    api.provide("parity-parts@1", { parts: ({ of }: { of: string }) => [`own ${of}`] });
    api.schedule("hourly", { every: "hour" }, () => {});
    api.schedule("month-end", { every: "month", day: 31, at: "23:30" }, () => {});
    api.on("contract.changed", () => {});
    api.mcpTool({
      name: "echo",
      description: "Says back the word it is given.",
      input: z.strictObject({ word: z.string().max(5) }),
      run: ({ word }) => ({ word }),
    });
    api.routes((app) => {
      app.get("/read", (c) => c.json({ by: c.get("user").role }));
      app.post("/write", (c) => c.json({ by: c.get("user").role }));
      app.get("/report", requireRole("editor"), (c) => c.json({ by: c.get("user").role }));
      app.delete("/all", requireRole("admin"), (c) => c.body(null, 204));
      // Two concurrent transactions, one that throws half way and one that nests.
      app.get("/transactions", async (c) => {
        await api.db.run(sql`CREATE TABLE IF NOT EXISTS parity_rows (v TEXT NOT NULL) STRICT`);
        const write = (v: string) => api.db.run(sql`INSERT INTO parity_rows (v) VALUES (${v})`);
        const pair = (v: string) =>
          api.transaction(async () => {
            await write(`${v}1`);
            await write(`${v}2`);
            return v;
          });
        const outcomes = await Promise.allSettled([
          pair("a"),
          api.transaction(async () => {
            await write("lost");
            throw new Error("half way");
          }),
          pair("b"),
          api.transaction(async () => {
            await write("outer");
            await pair("inner");
          }),
        ]);
        const rows = await api.db.all<{ v: string }>(sql`SELECT v FROM parity_rows ORDER BY rowid`);
        return c.json({
          outcomes: outcomes.map((o) => (o.status === "fulfilled" ? o.value : (o.reason.code ?? o.reason.message))),
          rows: rows.map((row) => row.v),
        });
      });
      // Reads a contract this plugin also provides, from every provider.
      app.get("/parts", async (c) => {
        const answers = await (api.contracts.get("parity-parts@1") as Parts).parts({ of: "x" });
        return c.json(answers.map(({ result }) => result));
      });
      // Calls the source with what the query says, and reports how it went.
      app.get("/source", async (c) => {
        const raw = c.req.query("key");
        const key: unknown = raw === "number" ? 7 : raw;
        try {
          return c.json(await (api.contracts.get("parity-source@1") as Source).read({ key }));
        } catch (error) {
          const { name, code } = error as Error & { code?: string };
          return c.json({ failed: name, code }, 502);
        }
      });
    });
  },
});
