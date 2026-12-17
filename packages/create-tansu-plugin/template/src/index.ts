import { definePlugin, requireRole } from "@tansuhq/sdk";
import { count, desc } from "drizzle-orm";
import { notes } from "./schema.ts";

// Notes: the routes behind the plugin's page, its widget and its form. Every
// route answers under /api/p/__PLUGIN_ID__/. GET needs a viewer and the other
// methods an editor; requireRole raises a route above that.

const MAX_TEXT = 280;

export default definePlugin({
  setup(api) {
    const limit = () => (typeof api.config.limit === "number" ? api.config.limit : 100);

    api.routes((app) => {
      // table: the latest notes first.
      app.get("/table/notes", async (c) => {
        const rows = await api.db.select().from(notes).orderBy(desc(notes.id)).limit(limit());
        return c.json({ rows, nextCursor: null });
      });

      // kpi: how many notes there are.
      app.get("/kpi/count", async (c) => {
        const [row] = await api.db.select({ value: count() }).from(notes);
        return c.json({ value: row?.value ?? 0 });
      });

      // form: add a note (an editor or an admin). The form checks the length
      // first; the server checks again, since anything can call the API.
      app.post("/notes", async (c) => {
        const body: unknown = await c.req.json().catch(() => null);
        const value = typeof body === "object" && body !== null ? (body as { text?: unknown }).text : undefined;
        if (typeof value !== "string")
          return c.json({ error: { code: "invalid_input", message: "text is a string" } }, 400);
        if (value.trim() === "" || value.length > MAX_TEXT)
          return c.json(
            {
              error: {
                code: "validation",
                message: "some fields are not valid",
                fields: { text: "__PLUGIN_ID__:form.textInvalid" },
              },
            },
            422,
          );
        const [row] = await api.db
          .insert(notes)
          .values({ text: value.trim(), createdOn: api.clock.today() })
          .returning({ id: notes.id });
        return c.json({ id: row?.id }, 201);
      });

      // Only an admin may clear every note.
      app.delete("/notes", requireRole("admin"), async (c) => {
        await api.db.delete(notes);
        return c.body(null, 204);
      });
    });
  },
});
