# Writing a plugin

This guide starts a plugin from the template and walks through each piece of it. [The plugin API](plugin-api.md) is the reference: when this guide and the reference disagree, the reference wins.

An AI agent can do the work: the template carries an `AGENTS.md` with the rules and the traps, and this repository has a skill, [`tansu-plugin`](../.claude/skills/tansu-plugin/SKILL.md), that takes an agent from the idea to a plugin seen running.

## Start

You need Node 26 (`.node-version`).

```bash
npm create tansu-plugin reading-list
cd reading-list
npm install
npm test
npm run build
npm run validate
```

The directory name gives the plugin id, without a leading `tansu-plugin-`. Pass `-- --id <id>` to choose another id. An id is kebab-case, 2 to 32 characters, and it can't be one the core keeps for itself (`tansu`, `core`, `api`, `p`, `plugins`, `mcp`). The id names everything the plugin owns: its routes (`/api/p/<id>/`), its tables (`<id with _>_<name>`), its i18n namespace (`<id>:`) and its settings.

The template is a small notes plugin. Every piece works, and Tansu's CI scaffolds it, validates it and runs its tests on every change, so you start from something known to pass. Replace the notes with your own domain one piece at a time, and run `npm test` after each.

### Before 1.0.0, or against a change of Tansu's own

The Tansu packages are not on npm before the first release, so `npm create` does not find the template yet. A clone of this repository gives the same plugin:

```bash
git clone https://github.com/tansuhq/tansu && cd tansu
npm ci --ignore-scripts && npm run build
npm run new-plugin -- ../reading-list
```

The plugin gets the packages as tarballs in `.tansu-packages/`, and its `package.json` points there. Keep that folder in the plugin's repository, or nobody else can install it. After you update and build the clone again, `npm run new-plugin -- --refresh ../reading-list` packs them anew. Once the packages are on npm, put their version in place of each `file:` in `package.json`, then delete `overrides`, the folder and the lockfile: a plugin that still points at `file:` can't be published.

## See it in Tansu

Tests don't show a page. From a clone that has been built, and with the plugin built too:

```bash
npm run try-plugin -- ../reading-list
```

validates the plugin, installs it in a scratch instance under the system's temporary folder, starts Tansu at <http://localhost:7171> and prints the password of its `admin`. After a change, build the plugin, stop the server with Ctrl+C and run the command again: the data stays. `--fresh` starts from an empty database, which you need after editing a migration that has already run. `--fresh --language it` sets it up in Italian: an instance has one language, chosen at setup. `--demo` fills the standard plugins with an invented household, for a plugin that reads their contracts. `--port` chooses another port, and `--check` uses a throwaway instance and stops as soon as the plugin runs, for a script.

A script signs in with `POST /api/_tansu/login` and `{"username": "admin", "password": "…"}`; the password is also in the instance's `try-plugin-password` file. The page of the template is at `/p/reading-list/notes`.

## What you get

```
package.json            npm metadata and the "tansu" manifest
AGENTS.md, CLAUDE.md    the rules, for an AI agent and for you
README.md               what the package's page on npm will show
config.schema.json      the plugin's settings, as JSON Schema
migrations/0001_create_notes.sql
src/schema.ts           Drizzle definitions that mirror the migrations
src/index.ts            definePlugin: the routes
src/pages/about.tsx     a custom page (React)
src/pages/pages.css     the custom page's styles
ui/notes.page.json      a declarative page: a KPI, a form and a table
ui/count.kpi.json       a Home widget
locales/en.json, it.json
test/plugin.test.ts     the routes, on the SDK's harness
test/about-page.test.tsx
vite.config.ts          builds the custom page and its stylesheet
```

### Take parts away

Delete `dist/` as well: a build does not remove what an earlier one wrote.

| Without | Delete |
|---|---|
| A custom page | `src/pages/`, `test/about-page.test.tsx`, `vite.config.ts`; in `package.json` the `about` page and its nav entry, `ui.css`, `ui.sdk`, `&& vite build`, and the development dependencies on Vite, Tailwind, React and `@tansuhq/ui`; `pages.about` in `locales/` |
| Settings | `config.schema.json`; in `package.json` `configSchema` and its line in `files`; `settings` in `locales/`; `api.config` in `src/index.ts` |
| Tables | `migrations/`, `src/schema.ts`; in `package.json` `migrations` and its line in `files`, `drizzle-orm` |
| A Home widget | its entry in `ui.widgets`; the file in `ui/` when no page uses it |

## The manifest

The `"tansu"` field of `package.json` tells Tansu what the plugin is without running its code. The template declares a `domain` plugin that runs on Node and on Workers, has tables and settings, two pages (one declarative, one custom), a Home widget and two sidebar entries. Every field is described in [Manifest](plugin-api.md#manifest). `engines.tansu` says which Tansu versions the plugin works with (the template starts from the version it came with, up to the next major), and `ui.sdk` says which version of the UI kit its custom page was built against.

The template's `package.json` has no `license` field. Choose a licence and add the field before you publish.

## Tables

A migration is hand-written SQLite SQL, numbered from `0001`. Once it has been published it never changes: Tansu records each migration's checksum and refuses to boot when a shipped migration changed. A later change goes in `0002_…`. Tables are named with the plugin's prefix, so `tables("reading-list")("notes", …)` in `src/schema.ts` defines `reading_list_notes`. A plugin never reads another plugin's tables; it uses a [contract](contracts/v1.md) instead.

The first test checks that `src/schema.ts` and the migrations describe the same columns. Keep it as the tables grow.

## Routes and roles

`api.routes` mounts a [Hono](https://hono.dev) app under `/api/p/<id>/`. Every route needs a signed-in user: `GET` needs a viewer, and every other method needs an editor. `requireRole("admin")` from the SDK raises one route to admin, as the template's `DELETE /notes` does. It can raise a route's role but never lower it.

Answer a form with 201 on success, or with 422 and `{"error": {"code": "validation", "fields": {"<field>": "<i18n key>"}}}` so the form can show the message beside the field. Check the input on the server even when the form checks it too, because anything can call the API.

Money is a safe integer in minor units, never a float, and a monthly series is keyed `YYYY-MM` ([ADR 0019](adr/0019-money-and-time.md)).

## Declarative pages and widgets

A page or widget under `ui/` is JSON: blocks that read the plugin's routes (`data.path`, relative to `/api/p/<id>/`) and send forms to them. It holds no HTML, no code and no colours, and every string is an i18n key with an `en` and an `it` entry. [The declarative spec](ui/declarative-spec.md) lists the blocks and what each route has to answer. Add a widget to `ui.widgets` and every user can place it on Home, away from the page: its title and its `empty` text have to make sense there, so no "set one below".

## Recipes

Each one was tried on a plugin made from the template. `subscriptions` stands for your plugin's id.

### Rows the user can edit

The table has a `version` column. A store reads the form's body and answers a row or a refusal, and `writeRoutes` gives it three routes on one path:

```ts
import { and, eq } from "drizzle-orm";
import { type FormBody, invalid, type Refusal, writeRoutes } from "@tansuhq/sdk";

type Row = { id: number; version: number };

/** The form's fields, checked, or what is wrong with one of them. */
const read = ({ amount }: FormBody) =>
  typeof amount === "number" && Number.isSafeInteger(amount) && amount > 0
    ? { amount }
    : invalid("amount", "subscriptions:errors.amount");

const store = {
  async add(body: FormBody): Promise<{ id: number } | Refusal> {
    const values = read(body);
    if ("refused" in values) return values;
    const [row] = await api.db.insert(items).values(values).returning({ id: items.id });
    return row as { id: number };
  },
  async change({ id, version }: Row, body: FormBody): Promise<Row | Refusal> {
    const values = read(body);
    if ("refused" in values) return values;
    const [row] = await api.db
      .update(items)
      .set({ ...values, version: version + 1 })
      .where(and(eq(items.id, id), eq(items.version, version)))
      .returning({ id: items.id, version: items.version });
    return row ?? { refused: "stale" };
  },
  async remove({ id, version }: Row): Promise<{ id: number } | Refusal> {
    const [row] = await api.db
      .delete(items)
      .where(and(eq(items.id, id), eq(items.version, version)))
      .returning({ id: items.id });
    return row ?? { refused: "stale" };
  },
};
api.routes((app) => writeRoutes(app, "/items", store));
```

On the page, the form that adds submits `POST items`. The table's `edit` names a form that submits `PATCH items`, its `remove` one with `"fields": []` that submits `DELETE items`, and the table's rows carry `id` and `version`. [`plugins/income`](../plugins/income/src/sources.ts) is a whole example, with names that must be unique.

### Another plugin's data

Name the contract in the manifest, `"optional": ["monthly-expenses@1"]`, or in `requires` when the plugin is useless without it. [Contracts](contracts/v1.md) lists what exists. Naming two that the same plugin provides is normal: `monthly-expenses@1` has the amounts and `expense-transactions@1` the categories' names.

```ts
import { addMonths, type MonthlyExpenses, type SingleClient } from "@tansuhq/contracts";

app.get("/kpi/spent", async (c) => {
  const expenses = api.contracts.get("monthly-expenses@1") as SingleClient<MonthlyExpenses> | null;
  if (!expenses) return c.json({ unavailable: "subscriptions:spent.unavailable" });
  const month = addMonths(api.clock.month(), -1);
  const [spent] = await expenses.series({ from: month, to: month });
  return c.json({ value: spent?.status === "complete" ? spent.total : null });
});
```

The answer is computed at each request, so it needs no listener. A plugin that keeps what it read listens to `contract.changed`. A test hands the harness an invented provider: `providers: { "monthly-expenses@1": { series: () => [] } }`.

To offer data instead, list the contract in `provides`, call `api.provide` in `setup`, emit `contract.changed` after each write, and run the contract's [conformance suite](plugin-api.md#testing-a-plugin) in a test.

### A tool for AI assistants

Add `zod` to `dependencies`, at the version `@tansuhq/sdk` uses.

```ts
api.mcpTool({
  name: "total",
  description: "What the household's subscriptions cost a month, in the instance's currency.",
  input: z.strictObject({}),
  run: async () => ({
    currency: api.instance.baseCurrency,
    monthly: amountText(await monthlyTotal(), api.instance.currencyExponent),
  }),
});
```

`harness.runTool("total", {})` runs it in a test. [MCP tools](plugin-api.md#mcp-tools) has the rules for names and descriptions.

### A scheduled job, and the internet

```ts
api.schedule("refresh-rates", { every: "day", at: "06:30" }, async ({ signal }) => {
  const response = await api.http.fetch("https://rates.example.org/today.json", { signal });
  if (!response.ok) throw new Error(`rates answered ${response.status}`);
  await store.saveRates(await response.json());
});
```

`harness.runJob("refresh-rates")` runs it in a test, where `fetch` is a function you pass to `createHarness`. Keep the last good answer in a table and say its date on the page, so that a service that is down leaves old figures and not an empty page.

## A custom page

When a declarative page isn't enough, a page can be a React module that `vite build` turns into `dist/pages/<page>.js`. It shares the shell's React and `@tansuhq/ui`, so it must leave them as bare imports, which `vite.config.ts` already does. Keep its logic in plain functions, like `loadCount`, so a test can call them without a browser.

Its classes come from `src/pages/pages.css`, built to `dist/pages/pages.css` and named in `ui.css`. Tailwind writes only the utilities the page uses, nested under `[data-tansu-plugin="<id>"]`, so they never reach the shell or another plugin. The stylesheet may use the shell's tokens, but literal colours, `url()` and `@import` are refused at install ([ADR 0028](adr/0028-custom-page-styles.md)).

## Settings and languages

`config.schema.json` describes the settings form. Each setting names its label, its help text and the lowest role that may change it. A route reads the current values from `api.config`, which follows a saved change without a restart. `locales/en.json` is required. Add `it.json` and any other language beside it: a missing key shows its English text.

## Tests

`@tansuhq/sdk/testing` runs the plugin as a server would. It applies the migrations to an in-memory SQLite, gives the plugin a fixed clock, and checks roles, settings and contract calls by the server's rules. `harness.request("/notes", { user })` calls a route as a given user, and `harness.sql` reads the tables directly. [Testing a plugin](plugin-api.md#testing-a-plugin) lists the rest. Fixtures are made up: never put real financial data in a test.

Three things check a plugin, and each misses what the others see:

| Check | Finds | Misses |
|---|---|---|
| `npm test` | wrong figures, a role that is too open, an unknown contract, a page whose route is missing (`checkSpecRoutes`), another plugin's table (`checkTableOwnership`) | how a page looks |
| `npm run validate` | a wrong manifest, spec or settings schema, a missing file, a text missing in English, an unknown icon | anything the code does |
| `npm run try-plugin` | a plugin that does not load on the real server, and, once you open it, a page that reads badly | figures nobody looked at |

## Publish and install

`npm run build`, then `npm run validate`, then `npm publish`. Keep the `tansu-plugin` keyword so the catalog finds the package. An administrator installs it from Settings → Plugins. The installer checks the manifest, refuses native code, never runs install scripts, backs up the database and restarts; if the plugin keeps the server from starting, safe mode brings back the previous set ([Install, upgrade and removal](plugin-api.md#install-upgrade-and-removal)).
