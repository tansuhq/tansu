import type { Greeting, SingleClient } from "@tansuhq/contracts";
import { definePlugin } from "@tansuhq/sdk";

// Toy consumer of greeting@1: one route that asks whichever plugin provides
// the contract, one setting, and the data behind its declarative page and
// Home widget. It never ships in a release image (M9-05).

export default definePlugin({
  setup(api) {
    // Counted in memory: a toy has no tables.
    let served = 0;
    const hello = (name: string) => (api.contracts.get("greeting@1") as SingleClient<Greeting>).hello({ name });

    api.routes((app) => {
      app.get("/message", async (c) => {
        try {
          const greeting = await hello(c.req.query("name") ?? "world");
          served += 1;
          // Read on every request: a saved setting applies without a restart.
          return c.json(api.config.shout === true ? { text: greeting.text.toUpperCase() } : greeting);
        } catch (error) {
          if ((error as { code?: unknown }).code === "invalid_input")
            return c.json({ error: { code: "invalid_input", message: "the name must be 1 to 100 characters" } }, 400);
          throw error;
        }
      });

      // kpi: greetings served, against the count before the latest one.
      app.get("/kpi/served", (c) => c.json({ value: served, previous: Math.max(0, served - 1) }));

      // kpi: the length of the greeting for `name`.
      app.get("/kpi/length", async (c) => {
        const { text } = await hello(c.req.query("name") ?? "world");
        return c.json({ value: text.length });
      });

      // kpi: an endpoint whose data needs a contract nobody provides.
      app.get("/kpi/weather", (c) => c.json({ unavailable: "greeting-consumer:kpi.noWeather" }));
    });
  },
});
