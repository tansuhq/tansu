import type { Greeting, SingleClient } from "@tansuhq/contracts";
import { definePlugin, requireRole } from "@tansuhq/sdk";

// Toy consumer of greeting@1: one route that asks whichever plugin provides
// the contract, one setting, and the data behind its declarative page and
// Home widget. It never ships in a release image (apps/server/Dockerfile).

// Made-up names for the table of greetings: a toy has no data of its own.
const NAMES: readonly string[] = [
  "Ada",
  "Grace",
  "Alan",
  "Edsger",
  "Barbara",
  "Ken",
  "Margaret",
  "Donald",
  "Frances",
  "John",
  "Radia",
  "Tim",
];
const PAGE = 50;

export default definePlugin({
  setup(api) {
    // Counted in memory: a toy has no tables.
    let served = 0;
    // Names added through the page's form, also in memory.
    const names = [...NAMES];
    // Each name's version, for the edit form's stale check: it goes up on every rename.
    const versions: number[] = names.map(() => 1);
    // The first name stands for a row a connector wrote: read-only, linked to its source.
    const SOURCE = "https://example.org/names/1";
    const hello = (name: string) => (api.contracts.get("greeting@1") as SingleClient<Greeting>).hello({ name });

    // A job the admin can watch run: it only logs how many greetings were served.
    api.schedule("tally", { every: "hour" }, () => {
      api.logger.info("greetings served", { served });
    });

    // The instance's data export: the names as CSV, the counter as JSON.
    api.exportData(() => [
      {
        name: "names",
        format: "csv",
        rows: names.map((name, index) => ({ id: index + 1, name, version: versions[index] ?? 1 })),
      },
      { name: "stats", format: "json", data: { served } },
    ]);
    // Its import adds the names this instance lacks; a name it has is skipped.
    api.importData((data) => {
      const result = { inserted: 0, updated: 0, skipped: 0 };
      const table = data.tables.find((t) => t.name === "names");
      for (const row of table?.format === "csv" ? table.rows : []) {
        const name = typeof row.name === "string" ? row.name.trim() : "";
        if (name === "" || name.length > 40 || names.some((known) => known.toLowerCase() === name.toLowerCase()))
          result.skipped += 1;
        else {
          names.push(name);
          versions.push(1);
          result.inserted += 1;
        }
      }
      return result;
    });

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

      // table: each name's greeting, sorted and paged by the server (cursor = offset).
      app.get("/table/greetings", async (c) => {
        const cursor = c.req.query("cursor") ?? "0";
        const offset = /^\d{1,6}$/.test(cursor) ? Number(cursor) : -1;
        if (offset < 0) return c.json({ error: { code: "invalid_input", message: "cursor is an offset" } }, 400);
        const limit = Math.min(PAGE, Math.max(1, Number.parseInt(c.req.query("limit") ?? "", 10) || PAGE));
        const field = c.req.query("sort") === "length" ? "length" : "name";
        const sign = c.req.query("direction") === "desc" ? -1 : 1;
        const rows = await Promise.all(
          names.map(async (name, index) => {
            const { text } = await hello(name);
            const row = { id: index + 1, version: versions[index] ?? 1, name, text, length: text.length };
            return index === 0 ? { ...row, sourceUrl: SOURCE } : row;
          }),
        );
        rows.sort((a, b) => sign * (field === "length" ? a.length - b.length : a.name.localeCompare(b.name, "en")));
        const end = offset + limit;
        return c.json({ rows: rows.slice(offset, end), nextCursor: end < rows.length ? String(end) : null });
      });

      // chart: the length of each name's greeting, in the order the names were added.
      app.get("/chart/lengths", async (c) => {
        const texts = await Promise.all(names.map(async (name) => (await hello(name)).text));
        return c.json({
          x: [...names],
          series: [
            { key: "greeting", values: texts.map((text) => text.length) },
            { key: "name", values: names.map((name) => name.length) },
          ],
        });
      });

      // pie, treemap, sankey: names grouped by first letter. A letter's order is
      // when its first name was added, so its colour never moves.
      const letters = () => {
        const groups = new Map<string, string[]>();
        for (const name of names) {
          const letter = name.charAt(0).toUpperCase();
          groups.set(letter, [...(groups.get(letter) ?? []), name]);
        }
        return [...groups].map(([letter, members], index) => ({ letter, members, order: index + 1 }));
      };
      app.get("/chart/letters", (c) =>
        c.json({
          items: letters().map(({ letter, members, order }) => ({
            key: letter,
            label: letter,
            value: members.length,
            order,
          })),
        }),
      );
      app.get("/chart/letter-tree", (c) =>
        c.json({
          items: letters().map(({ letter, members, order }) => ({
            key: letter,
            label: letter,
            value: members.length,
            order,
            children: members.map((name) => ({ key: name, label: name, value: 1 })),
          })),
        }),
      );
      app.get("/chart/name-flow", (c) => {
        const groups = letters();
        return c.json({
          nodes: [
            ...groups.map(({ letter, order }) => ({ key: `letter-${letter}`, label: letter, order })),
            { key: "short", label: "1-4" },
            { key: "long", label: "5+" },
          ],
          links: groups.flatMap(({ letter, members }) => {
            const few = members.filter((name) => name.length <= 4).length;
            return [
              ...(few > 0 ? [{ source: `letter-${letter}`, target: "short", value: few }] : []),
              ...(members.length > few
                ? [{ source: `letter-${letter}`, target: "long", value: members.length - few }]
                : []),
            ];
          }),
        });
      });

      // form: add a name to the table; a name already there is refused field by field (422).
      app.post("/names", async (c) => {
        const body: unknown = await c.req.json().catch(() => null);
        const name = typeof body === "object" && body !== null ? (body as { name?: unknown }).name : undefined;
        if (typeof name !== "string" || name.trim() === "" || name.length > 40)
          return c.json({ error: { code: "invalid_input", message: "name is 1 to 40 characters" } }, 400);
        if (names.some((known) => known.toLowerCase() === name.trim().toLowerCase()))
          return c.json(
            {
              error: {
                code: "validation",
                message: "some fields are not valid",
                fields: { name: "greeting-consumer:form.taken" },
              },
            },
            422,
          );
        names.push(name.trim());
        versions.push(1);
        return c.json({ id: names.length }, 201);
      });

      // table edit: rename a name; a stale version is a 409, a taken name a 422.
      app.patch("/names", async (c) => {
        const body = (await c.req.json().catch(() => null)) as {
          id?: unknown;
          version?: unknown;
          name?: unknown;
        } | null;
        const index = typeof body?.id === "number" ? body.id - 1 : -1;
        const name = typeof body?.name === "string" ? body.name.trim() : "";
        if (index <= 0 || index >= names.length || name === "" || name.length > 40)
          return c.json(
            { error: { code: "invalid_input", message: "an editable id and a name of 1 to 40 characters" } },
            400,
          );
        if (body?.version !== versions[index])
          return c.json({ error: { code: "conflict", message: "the name changed since it was read" } }, 409);
        if (names.some((known, at) => at !== index && known.toLowerCase() === name.toLowerCase()))
          return c.json(
            {
              error: {
                code: "validation",
                message: "some fields are not valid",
                fields: { name: "greeting-consumer:form.taken" },
              },
            },
            422,
          );
        names[index] = name;
        versions[index] = (versions[index] ?? 1) + 1;
        return c.json({ id: index + 1, version: versions[index] });
      });

      // requireRole raises the default rule: editors read the renames, only admins reset the list.
      app.get("/names/renames", requireRole("editor"), (c) =>
        c.json({ renames: versions.reduce((sum, version) => sum + version - 1, 0) }),
      );
      app.delete("/names", requireRole("admin"), (c) => {
        names.splice(0, names.length, ...NAMES);
        versions.splice(0, versions.length, ...NAMES.map(() => 1));
        return c.body(null, 204);
      });

      // kpi: an endpoint whose data needs a contract nobody provides.
      app.get("/kpi/weather", (c) => c.json({ unavailable: "greeting-consumer:kpi.noWeather" }));
    });
  },
});
