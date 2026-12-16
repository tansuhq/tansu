import { definePlugin } from "@tansuhq/sdk";
// Toy consumer of greeting@1: one route that asks whichever plugin provides
// the contract. It never ships in a release image (M9-05).
export default definePlugin({
  setup(api) {
    api.routes((app) => {
      app.get("/message", async (c) => {
        const greeting = api.contracts.get("greeting@1");
        try {
          return c.json(await greeting.hello({ name: c.req.query("name") ?? "world" }));
        } catch (error) {
          if (error.code === "invalid_input")
            return c.json({ error: { code: "invalid_input", message: "the name must be 1 to 100 characters" } }, 400);
          throw error;
        }
      });
    });
  },
});
//# sourceMappingURL=index.js.map
