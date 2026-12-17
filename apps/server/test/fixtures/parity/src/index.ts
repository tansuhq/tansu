import { definePlugin, requireRole } from "@tansuhq/sdk";

// The plugin that goes through both hosts in harness-parity.test.ts: a bit
// of every registration, routes at each role rule, and calls across a
// contract that can fail on either side.

type Source = { read(input: { key: unknown }): Promise<{ value: number }> };

export default definePlugin({
  setup(api) {
    api.provide("parity-count@1", { count: ({ month }: { month: string }) => ({ total: month.length }) });
    api.schedule("hourly", { every: "hour" }, () => {});
    api.schedule("month-end", { every: "month", day: 31, at: "23:30" }, () => {});
    api.on("contract.changed", () => {});
    api.routes((app) => {
      app.get("/read", (c) => c.json({ by: c.get("user").role }));
      app.post("/write", (c) => c.json({ by: c.get("user").role }));
      app.get("/report", requireRole("editor"), (c) => c.json({ by: c.get("user").role }));
      app.delete("/all", requireRole("admin"), (c) => c.body(null, 204));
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
