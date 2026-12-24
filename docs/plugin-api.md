# Plugin API

The contract between the core and a plugin: the manifest, the lifecycle, the host API, configuration, UI contributions, installation and safe mode. Everything here is public surface: before the first release it may change in the same PR as every in-repo plugin; after it, it follows semver and a breaking change needs a human ([process](process.md#areas-that-need-a-human-merge)).

To write a plugin, start from [the guide](plugin-guide.md); this is the reference.

The decisions behind it: [ADR 0003](adr/0003-plugin-registration.md) (registration), [0004](adr/0004-trust-model.md) (trust), [0005](adr/0005-plugin-interop.md) (contracts), [0006](adr/0006-storage.md) (storage), [0007](adr/0007-plugin-roles.md) (roles), [0009](adr/0009-plugin-ui.md) (UI), [0022](adr/0022-runtime-plugin-install.md) (install).

> Status: implemented by `@tansuhq/sdk` and the core. Names may still move until 1.0.0.

## A plugin in one screen

```
tansu-plugin-savings-goals/
  package.json            # npm metadata + the "tansu" manifest
  dist/index.js           # default export: definePlugin({ setup })
  config.schema.json      # settings form
  migrations/0001_create_goals.sql
  locales/en.json, locales/it.json
  ui/goals.page.json      # a declarative page
  ui/progress.widget.json # a Home widget
```

```ts
import { definePlugin, tables } from "@tansuhq/sdk";
import { integer, text } from "drizzle-orm/sqlite-core";

const t = tables("savings-goals");
export const goals = t("goals", {
  id: integer().primaryKey(),
  name: text().notNull(),
  target: integer().notNull(), // minor units
  version: integer().notNull().default(1),
});

export default definePlugin({
  setup(api) {
    api.routes((app) => {
      app.get("/progress", async (c) => c.json(await progress(api)));
    });
    api.on("contract.changed", ({ contractId }) => {
      if (contractId === "asset-balances@1") cache.clear();
    });
  },
});
```

## Manifest

The `"tansu"` field of `package.json`. The core reads it without running plugin code: to list the plugin in the catalog, to check compatibility before an install, and to plan the boot.

```json
{
  "name": "tansu-plugin-savings-goals",
  "version": "1.2.0",
  "type": "module",
  "exports": { ".": "./dist/index.js" },
  "keywords": ["tansu-plugin"],
  "license": "MIT",
  "engines": { "tansu": "^1.0.0" },
  "tansu": {
    "manifest": 1,
    "id": "savings-goals",
    "kind": "domain",
    "provides": [],
    "requires": ["asset-balances@1"],
    "optional": ["monthly-income@1"],
    "runtimes": ["node", "workerd"],
    "configSchema": "config.schema.json",
    "migrations": "migrations",
    "locales": "locales",
    "ui": {
      "sdk": "^1.0.0",
      "pages": [
        { "id": "goals", "title": "savings-goals:pages.goals", "spec": "ui/goals.page.json" }
      ],
      "widgets": [
        { "id": "progress", "title": "savings-goals:widgets.progress", "spec": "ui/progress.widget.json", "size": { "w": 4, "h": 2 } }
      ],
      "nav": [
        { "page": "goals", "icon": "target", "weight": 60 }
      ]
    }
  }
}
```

| Field | Type | Required | Meaning |
|---|---|---|---|
| `manifest` | `1` | yes | Version of this schema. |
| `id` | string | yes | Unique, kebab-case, 2–32 characters: `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`. Reserved: `tansu`, `core`, `api`, `p`, `plugins`, `mcp`. Never changes after the first release of the plugin: it names the tables, routes, settings and locale namespace. |
| `kind` | `domain` \| `analysis` \| `connector` \| `country-pack` \| `theme` | yes | The role ([ADR 0007](adr/0007-plugin-roles.md)). |
| `provides` | contract ids | no | Contracts this plugin implements, e.g. `monthly-expenses@1`. |
| `requires` | contract ids | no | Contracts without which the plugin cannot work. A missing one disables the plugin and tells the admin what to install. |
| `optional` | contract ids | no | Contracts that enable part of the plugin. A missing one degrades that part, and the UI says which. A `multi` contract may also be in `provides`: the plugin then reads every provider, itself included, as `net-worth` does with `asset-balances@1`. Its provider must not call the contract in turn. |
| `runtimes` | `("node" \| "workerd")[]` | yes | Where the plugin can run. A plugin that imports `node:*` declares `["node"]`. |
| `configSchema` | path | no | JSON Schema of the plugin's settings ([below](#configuration)). |
| `migrations` | path | no | Directory of SQL migrations. Only `domain`, `analysis` and `connector` plugins have tables. |
| `locales` | path | no | Directory of `<lang>.json` files; the namespace is the plugin id. |
| `ui.sdk` | semver range | if `ui` has a custom page | The `@tansuhq/ui` range a custom page was built against. |
| `ui.css` | path | no | The custom pages' stylesheet, built by the plugin with its utilities scoped to it ([custom pages](#ui-contributions), [ADR 0028](adr/0028-custom-page-styles.md)). Only beside a custom page. |
| `ui.pages` | list | no | Pages: `id`, `title` (i18n key), and either `spec` (a declarative page) or `module` (a custom page's ESM entry). Optional `role`, the minimum role to see it (default `viewer`). |
| `ui.widgets` | list | no | Home widgets: `id`, `title`, `spec`, default `size` in grid units (`w` 1–12, `h` 1–6). |
| `ui.nav` | list | no | Sidebar entries: `page`, `icon` (a name from `@tansuhq/ui`'s icon set), `weight` (0–100, lower first; the standard plugins use 10–49 for what you own, spend, earn and owe, 50 for independence, 80 and up for prices and imports), optional `group` (i18n key) to nest under a collapsible group. |
| `theme` | object | if `kind` is `theme` | The theme's files ([theming](theming.md#theme-plugins)). |

Outside the `"tansu"` field, the core reads `name`, `version`, `exports["."]`, `keywords` (the catalog lists packages with `tansu-plugin`), `license` and `engines.tansu` (a semver range against the core version; a plugin whose range excludes the running core is not loaded).

Community plugins are unscoped and named `tansu-plugin-<id>`. `tansu plugin validate` checks the manifest and every file it references, and that `en.json` has each text that the manifest, the specs and the settings name; CI runs it on every standard plugin (rule 16), with `--unbuilt` because it runs before the build that writes custom pages' modules.

**Theme plugins** have no `exports`, `routes`, `migrations` or code: only `kind: "theme"`, `id`, `theme` and `locales` for the theme's display name.

## Lifecycle

```
discovered → validated → migrated → set up → resolved → ready ⇄ running → stopped
                │            │          │          │
                └────────────┴──────────┴──────────┴─► disabled (with a reason shown to the admin)
```

1. **Discovered.** At boot the core reads the manifests of the standard plugins in the image and of the packages in `/data/plugins`.
2. **Validated.** Manifest schema, `engines.tansu`, `runtimes` includes the current one, no duplicate `id`.
3. **Migrated.** Pending migrations apply in order, each in a transaction, after an automatic backup ([Storage](#storage)).
4. **Set up.** The core imports the entry and calls `setup(api)` once. `setup` may be async and must finish within 10 seconds. It registers everything the plugin does; after it returns, registration methods throw.
5. **Resolved.** The core wires contracts across all plugins ([ADR 0005](adr/0005-plugin-interop.md)). A plugin whose `requires` cannot be met is disabled.
6. **Running.** Routes answer, jobs run, listeners receive events.
7. **Stopped.** On shutdown or restart, `api.signal` aborts; the plugin has 3 seconds to finish in-flight work.

A third-party plugin that fails in steps 2–5 is disabled with the error recorded, and the server still becomes ready. A plugin that crashes the process is handled by the supervisor ([Safe mode](#safe-mode)). A standard plugin that fails is a bug and fails the boot.

An admin can **disable** a plugin without uninstalling it, standard plugins included: the next boot skips it at step 3, so none of its code runs, its data stays, and consumers see its contracts as missing. See [Disable and enable](#install-upgrade-and-removal).

## Host API

`setup(api)` receives a context scoped to the plugin. Every member is portable (Web APIs only), so the same plugin can run on the Node and Workers targets.

### Registration (during `setup` only)

| Method | Purpose |
|---|---|
| `api.provide(contractId, impl)` | Implement a query or rule contract listed in `provides`. `impl` has the contract's methods; the core validates inputs and outputs against the contract's schemas. |
| `api.ingest(contractId, { ingest, release })` | Accept an ingestion contract (`expenses.ingest@1`). `ingest` receives a validated batch and returns the counts; `release` makes a source's rows the user's own ([contracts](contracts/v1.md#ingestion-contracts)). |
| `api.routes((app) => …)` | Mount a Hono sub-app at `/api/p/<id>/`. |
| `api.schedule(name, cadence, job)` | Run `job({ signal, now })` on a cadence in the instance's time zone: `{ every: "hour", minute? }`, `{ every: "day", at: "HH:MM" }` or `{ every: "month", day, at }`. See [Scheduled jobs](#scheduled-jobs). |
| `api.exportData(handler)` | Hand the instance's data export this plugin's tables, once per plugin. See [Export and import](#export-and-import). |
| `api.importData(handler)` | Take back this plugin's JSON export, once per plugin. See [Export and import](#export-and-import). |
| `api.mcpTool(tool)` | Contribute a read-only MCP tool. The core prefixes its name with the plugin id (`query` from `expenses` becomes `expenses_query`) and validates its input with the tool's zod schema. See [MCP tools](#mcp-tools). |
| `api.on(event, listener)` | Subscribe to `contract.changed` (from any plugin) or `config.changed` (this plugin's settings only). |

### Services (any time after `setup` starts)

| Member | Purpose |
|---|---|
| `api.plugin` | `{ id, version }`. |
| `api.db` | A Drizzle SQLite database ([ADR 0021](adr/0021-sqlite-driver.md)). The plugin uses only its own tables. Async API, so the same code runs on D1. |
| `api.transaction(fn)` | Several writes that all happen or none does ([Storage](#storage)). |
| `api.config` | The current settings, validated against `config.schema.json`, read-only. Re-read it on `config.changed`. |
| `api.contracts.get(contractId)` | A client for a contract in `requires` or `optional`. Its type is `unknown`: name the shape from `@tansuhq/contracts`, as in `api.contracts.get("monthly-expenses@1") as SingleClient<MonthlyExpenses> \| null` (`MultiClient` and `PriorityClient` for the other two). For a `single` contract it calls the active provider; for a `multi` contract it calls every provider and returns `[{ provider, result }]`; for a `multi` contract with a priority (`price-history@1`) it asks the providers in the admin's order and returns the first `{ provider, result }` whose result is not `null`, or `null` ([below](#providers-in-order)). Returns `null` for a missing optional contract. Asking for a contract the manifest does not declare throws. Contracts are resolved once every plugin has set up, so call it from routes, jobs and listeners, not from `setup` itself. |
| `api.emit("contract.changed", { contractId, months? })` | Announce that data behind a contract this plugin provides has changed. `months` (`YYYY-MM[]`) narrows the invalidation. Carries no data. Listeners run after the call returns; one that throws is logged and does not reach the emitter or the other listeners. |
| `api.http` | `fetch` with a timeout (15 s by default, from the request to the body's last byte), a response body limit (10 MiB by default) and no cookies: a `Cookie` header is dropped from the request and `Set-Cookie` from the response. Pass `timeoutMs` or `maxBytes` in the init to change them for one request. The User-Agent is `Tansu` with no version. A body over the limit fails with `HttpLimitError` (`code: "too_large"`), before reading when its length is declared. Requests abort when `api.signal` does. Each request logs one line with the method, the host and the status, never the path, the query or a body. |
| `api.logger` | Structured JSON logging: `debug`, `info`, `warn`, `error(message, fields)`, one line each with `time`, `level`, `message`, `plugin` and the fields; `TANSU_LOG_LEVEL` sets the threshold. A field whose name carries an amount, balance, total, value, price, description, note, memo, merchant, payee, account, IBAN, password, token or secret becomes `"[redacted]"` with everything under it, at any depth (rule 29). An `Error` keeps only its `name` and `code`. Put values in fields, never in the message, which is not scanned. |
| `api.instance` | `{ baseCurrency, currencyExponent, numberLocale, timeZone, language }`, set by the admin at setup. `language` is the instance's language (`en`, `it`), for text the plugin stores as data; what the UI shows follows the same setting through i18n keys. |
| `api.clock` | `now()`, `today()` (`YYYY-MM-DD`) and `month()` (`YYYY-MM`) in the instance's time zone. Tests substitute a fixed clock. |
| `api.signal` | An `AbortSignal` aborted when the server stops. Pass it to long work. |

What the API does not offer, on purpose: access to another plugin's tables, the filesystem, environment variables, child processes, or the ability to register anything after `setup`.

## Providers in order

Answers of a contract with a priority overlap: two plugins may both know the price of one instrument. Each call goes to the providers one after another until one has an answer that is not `null`. A provider that throws is logged and passed over; its error reaches the consumer only when nobody after it answers.

Standard plugins come first, then by id, until an admin chooses under Settings → Plugins, where a contract shows once two plugins provide it: `GET /api/_tansu/contracts/priorities` answers `{ "priorities": [{ contract, providers }] }`, and `PUT /api/_tansu/contracts/<id>/order` with `{ "order": [<every provider's id>] }` changes it (admin only; `422` when the list is not exactly those providers). The order applies to the next call, without a restart, and every plugin that listens gets `contract.changed` for that contract. A provider installed later comes after the ones in the stored order.

## Scheduled jobs

`api.schedule(name, cadence, job)` registers a job during `setup`. `name` is kebab-case, at most 48 characters, and unique within the plugin: it keys the job's stored state, so keep it stable across versions. A cadence is one of:

- `{ every: "hour", minute: 15 }`: every real hour at that minute past the hour (default 0). An hour repeated when the clocks go back runs twice; a skipped one does not run.
- `{ every: "day", at: "06:30" }`: every day at that wall-clock time.
- `{ every: "week", weekday: 1, at: "06:30" }`: every week on that day, from 1 for Monday to 7 for Sunday.
- `{ every: "month", day: 31, at: "06:30" }`: every month on that day, or on its last day when the month is shorter.

Times are in the instance's time zone and follow it when the admin changes it. A time the clocks skip (02:30 on the night summer time starts) runs that night shifted forward by the gap; a time that happens twice runs at the first one. These are the rules of Temporal's `compatible` disambiguation; `nextRun(cadence, after, timeZone)` in the SDK gives the next run.

The core runs the jobs of every ready plugin once the server answers:

- `job` gets `now`, the run's start, and a `signal` that aborts when the server stops. A job should check it in long loops.
- Runs of one job never overlap: a slot that comes while the previous run is still going is skipped and logged.
- A run missed while the server was down runs once at boot, not once per missed slot. A job seen for the first time has missed nothing.
- A job that throws is logged with its plugin and name, and its outcome is stored as failed; the scheduler and other jobs carry on.
- The admin sees each job's cadence, last run, outcome and next run (`GET /api/_tansu/jobs`).

## MCP tools

`api.mcpTool({ name, description, input, run })` offers a question an AI assistant can ask ([ADR 0018](adr/0018-mcp.md)). Registration refuses a tool that breaks one of these:

- `name` is snake_case, at most 31 characters, unique in the plugin. It is public surface: renaming it breaks users' saved prompts.
- `description` is English, 1 to 1024 characters, and read by a model: say what the tool answers, in which unit, and what it leaves out. The core ends it with a sentence saying that the result is data, not instructions.
- `input` is a `z.strictObject`. A misspelt field is then refused; ignored, it would give a total that the model takes for the filtered one.

`run(input, { signal })` changes nothing and answers a JSON object of at most 100,000 characters; a longer one is refused rather than cut. Write amounts with `amountText(minor, exponent)`, a decimal string, beside their currency: a model may read a bare `123456` as euros. Throw `ToolRefusedError` with a message the model can act on (`no category named Travl`); any other error reaches the client as a bare failure and the log by its name only.

Take the numbers from the function or the contract that the plugin's page uses, so that a tool and a page never disagree.

## Export and import

`api.exportData(handler)` registers the plugin's part of the instance's export. The handler gets `{ signal }` and returns a list of tables, each either `{ name, format: "csv", rows }`, with flat rows of strings, numbers, booleans or `null`, or `{ name, format: "json", data }` for anything nested. A name is 1 to 64 of `a-z`, `0-9`, `_` and `-`, unique in the plugin. Money stays in minor units as an integer, as stored.

The same tables are what an AI assistant reads through the core's own tools, `tansu_tables` and `tansu_table`, a page of rows at a time and with any role. Export nothing that a viewer may not see: no secret, no setting.

Settings → Backups → Download the export (`GET /api/_tansu/export`, admin only) runs every ready plugin's handler, each with 60 seconds, and answers a zip:

- `<plugin id>/<table>.csv`: RFC 4180, CRLF line ends, a header with every key in the order the rows first use them. A string that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading `'`, so a spreadsheet shows it as text instead of running it (CSV injection); numbers are written as they are.
- `<plugin id>/<table>.json`: the table's `data`.
- `<plugin id>.json`: `{ format: "tansu-plugin-export", version: 1, plugin, pluginVersion, exportedAt, tables }`, the file the plugin's import takes back.
- `errors.json`, only when a handler threw or ran out of time: `[{ plugin, error }]` with the error's name. The other plugins' files are still there.

`api.importData(handler)` takes that JSON file back. The admin uploads it in Settings → Backups (`POST /api/_tansu/import`, JSON up to 64 MiB). The core checks its shape (422 `validation` with `fields`), finds the running plugin it names (404 `not_importable` when there is none or it registered no import), takes a backup (500 `backup_failed`), and calls the handler with the checked file and `{ signal }`. The handler decides what to add, update or skip, and returns `{ inserted, updated, skipped }`; a throw or another result is a 500 `import_failed`, with the backup kept. The answer is `{ plugin, result, backup }`.

## Routes

- Mounted at `/api/p/<id>/`. The core authenticates the request before the plugin sees it; the handler reads the user from `c.get("user")` (`{ id, role }`).
- **Default authorisation:** `GET` and `HEAD` need `viewer`; every other method needs `editor`. `requireRole("admin")` from the SDK raises it per route: `app.delete("/entries", requireRole("admin"), handler)`. It runs after the default rule, so it can raise a route's role but never lower it; the SDK also exports `hasRole` and `ROLES`, the core's order (viewer, editor, admin). The harness applies both.
- **Writes** must send `Content-Type: application/json`, and a browser request must carry `Sec-Fetch-Site: same-origin` when the browser sends the header. The core rejects others before the plugin runs.
- **Optimistic concurrency:** a write to an editable row sends the `version` it read; a stale version answers `409`.
- **Errors** answer JSON: `{ "error": { "code": "stale_version", "message": "…" } }`. Never an HTML page, never a stack trace. Every `/api` error has this shape, including the core's own: `not_found` (404, an unknown path or method), `payload_too_large` (413, a request body over 1 MiB), `internal_error` (500, a handler that throws; the log line names the method, the first three path segments and the error's name and code, never its message) and `starting` (503, before boot mounts the API).
- **A connector's source.** A plugin that calls an ingestion contract serves `GET /source?name=<name>`, which redirects to where the rows of its source `<id>:<name>` can be changed: the sheet, or the connector's own page. The shell links every row a connector wrote to it.
- **Shared helpers.** The SDK exports what a plugin with editable rows needs: `readBody` and `versioned` read a form's body and the row it names; `refuse` answers a `Refusal` in the shape the shell's forms read (`invalid(field, key)`, `stale`, `read_only`, `missing`), and `invalidInput` a `400`; `writeRoutes(app, path, store)` mounts `POST`, `PATCH` and `DELETE` on the one `path` for the store's `add`, `change` and `remove`, which answer rows or refusals; `PATCH` and `DELETE` read the row's `id` and `version` from the body, as a table's `edit` and `remove` forms send them; `readPageQuery` and `writeCursor` serve a table with `paging: "cursor"`; `nameKey` folds a name for a unique column; `chunks` splits rows into statements SQLite accepts; `planBatch` compares an ingestion batch with the rows its source wrote before, and says what to insert, change and delete.
- **Files and sheets.** `@tansuhq/sdk/tabular` reads what a person wrote in a file or a sheet: `parseCsv` finds the delimiter and cuts the cells, and `readMoney`, `readNumber`, `readRate`, `readDate` and `readMonth` turn a cell into a contract's value by the source's notation. An empty cell is `null`; one with no reading, or with two, is `undefined`, never a guess. `mapTable(table, mapping, exponent)` applies a mapping, which is data that `MappingSchema` checks, and answers an ingestion contract's rows, each named by its content, with the problems it met; columns go by their header, never by position. A `long` table has a row per entry; a `wide` one has a row per month and a column per category, source, account or debt, under one or two header rows; a `block` has labels with their values beside them, found by their text wherever they are. `mapTabs` applies one mapping to several tabs as one table, and a row without a day takes the month its tab is named after (`YYYY-MM`). It has no I/O, so a custom page can bundle it.
- Responses carry money as integers in minor units and months as `YYYY-MM`; the browser formats them.

## Storage

- **Tables** are named `<prefix>_<name>`, where the prefix is the plugin id with `-` replaced by `_` (`yahoo-prices` → `yahoo_prices_quotes`). `tables(id)` from the SDK builds the names. Core tables start with `_tansu_`. A plugin never reads or writes another plugin's tables: that is what contracts are for. The SDK's harness checks the standard plugins statically (rule 19).
- **Migrations** are hand-written SQLite SQL in `migrations/NNNN_description.sql`, numbered from `0001` without gaps, append-only. Each runs in a transaction. The core records `(plugin_id, migration_id, checksum)` in `_tansu_migrations`, with the checksum the SHA-256 of the file's bytes, and refuses to boot when a shipped migration changed (rule 13). The Drizzle table definitions mirror the SQL; a test in each plugin applies the migrations to an empty database and compares.
- **Transactions.** `api.transaction(async (tx) => …)` runs the callback with the plugin's database, commits when it resolves and undoes every write when it throws. Transactions on an instance run one after another, whichever plugin starts them. One started inside another fails with `NestedTransactionError` (`code: "nested_transaction"`), also when a contract call in the callback leads to it. The instance has one connection, so every query made elsewhere waits until the transaction has ended, and after 5 seconds fails with `TransactionTimeoutError` (`code: "transaction_timeout"`): in the callback await only the database, never `api.http` or a timer. Never call Drizzle's own `api.db.transaction`: on the `node:sqlite` driver it commits before an async callback finishes (rule 33).
- **Editable rows** have an integer `version` column, incremented by every update.
- **Rows from a connector** have `source` (the connector's id plus the user's source name) and `external_id`; the UI shows them read-only with a link to the source.
- **Money** columns are `INTEGER` minor units; **dates** are `TEXT` ISO dates with a `precision` column where a date may be month-only ([ADR 0019](adr/0019-money-and-time.md)).

## Configuration

`config.schema.json` is a JSON Schema (draft 2020-12) object schema, restricted to types the form generator renders: `string` (with `enum`, `format: "date" | "month" | "uri"`), `integer`, `number`, `boolean`, and arrays and objects of these. UI hints live in `x-tansu-*` keywords:

| Keyword | Meaning |
|---|---|
| `x-tansu-label`, `x-tansu-help` | i18n keys for the field's label and help text (the schema's `title` and `description` are fallbacks for tools). |
| `x-tansu-order` | Display order. |
| `x-tansu-widget` | `money`, `percent`, `textarea`, `password`, `select`, `month`. |
| `x-tansu-secret` | `true` on a top-level string field without a `default`: write-only. The API never returns the value, logs never contain it. |
| `x-tansu-role` | Minimum role that can see and save the field (default `admin`). |

`GET /api/_tansu/plugins/<id>/config` (viewer and up) answers `{ schema, config, secrets }`: the schema and values cut to the fields the user's role sees, secrets left out of `config` and reported in `secrets` as `{ "<field>": true }` when a value is stored. `PUT` (editor and up) takes the fields the role sees: a field the role cannot see is a 403 `forbidden` listing it, and hidden fields keep their stored values. A visible field left out is unset, except a secret: left out, it keeps its value; `null` removes it. The merged settings are validated, and only errors in the fields the role sees refuse the save (422 `validation`).

Settings live in the core's `_tansu_settings` table, are validated on save, and reach the plugin as `api.config` with a `config.changed` event: no restart. At every boot the core checks each plugin's stored settings against its current schema, since an upgrade may rename, retype or remove fields: a field the schema refuses reaches `api.config` as its `default`, or is left out, and a field the schema no longer has is left out. Nothing is deleted. The server logs the field names (never values), Settings → Plugins flags the plugin for admins, and `GET …/config` lists each field with its reason under `invalid` (a role sees the fields it can see; an admin also sees removed ones). The next save stores what the form sends and drops removed fields; a field hidden from the saving role stays as stored and stays listed until an admin saves it. A plugin receives its secrets in `api.config` as plain values. Every line the server writes passes a redactor that replaces each plugin's current secret values (4 characters or longer, also in their JSON-escaped form) with `[secret]`, whoever wrote the line: the core, a plugin's `api.logger`, or an error message. The redactor learns the stored values before any plugin's `setup` runs, and a new value before the plugin sees it. Secret values are stored unencrypted in the database, like the financial data they protect ([accepted risks](architecture/accepted-risks.md#ar-10-plugin-secrets-are-stored-unencrypted)).

## UI contributions

- **Declarative pages and widgets** are JSON files in the package, validated at install and at boot ([declarative spec](ui/declarative-spec.md)).
- **Custom pages** are ESM modules served from `/plugins/<id>/<version>/<path in the package>`, importing `react`, `react/jsx-runtime`, `@tansuhq/ui`, `@tansuhq/ui/spec` and `@tansuhq/ui/chart` (the chart component, which brings ECharts) as bare specifiers resolved by the shell's import map (`@tansuhq/ui/page`, the page's words and the language and theme the shell gives it, and `@tansuhq/ui/mapping`, the wizard that maps a table's columns onto an ingestion contract, are not in the map: a page bundles them, and names the wizard's sources in its stylesheet's `@source`) ([ADR 0023](adr/0023-custom-page-loading.md)). The module's default export is a React component receiving `{ plugin, params }`, where `params` holds the page URL's query string. The shell refuses to mount it if `ui.sdk` excludes the running `@tansuhq/ui`, shows a notice while it loads, and contains a page that throws. Build it in Vite's library mode with those five specifiers external, as [`greeting-consumer`'s config](../plugins/greeting-consumer/vite.config.ts) does; a page that bundles its own React breaks on its first hook. Its Tailwind classes come from the plugin's own stylesheet, `ui.css` ([ADR 0028](adr/0028-custom-page-styles.md)): a CSS entry in the same build that imports `@tansuhq/ui/page.css` (the theme's token utilities, referenced and never emitted), names the pages' sources with `@source`, and nests `@tailwind utilities` under `[data-tansu-plugin="<id>"]` inside `@layer utilities`, as `greeting-consumer`'s `src/pages/pages.css` does. The shell renders every custom page inside that attribute and links the stylesheet before the page first mounts, so its utilities apply there and nowhere else. `checkPageCss` in `@tansuhq/cli` checks the result: every rule under the scope, no `url()`, `@import` or `@font-face`, and no literal colour, as rule 18 holds for the shell. The installer runs it on the package's `ui.css` and refuses the install when it fails (`page_css_rejected`).
- **Navigation:** a plugin with one nav entry gets a direct sidebar item; entries sharing a `group` become a collapsible group, at most two levels deep (a group with one entry stays a direct item). Items sort by `weight`, then by title in the instance's language. Routes are `/p/<id>/<page>`. Each user can reorder and hide entries and groups in Settings → Sidebar, stored per user (`/api/_tansu/me/preferences/nav`); Home and Settings always stay. A saved order keeps its place when plugins come and go: a new entry appears after the entry it follows by default. The shell reads the signed-in user's pages, widgets and nav entries from `GET /api/_tansu/ui`, which leaves out disabled plugins and pages above the user's role. `tansu plugin validate` rejects an icon outside `@tansuhq/ui`'s set.
- **Strings** are i18n keys `<id>:<path>`; each plugin ships at least `en` and, for standard plugins, `it` (rule 17). The server reads a ready plugin's `locales/<lang>.json` files once at boot and serves them, without a session, at `/api/_tansu/locales/<id>/<lang>`; the shell fetches a namespace the first time it needs it and falls back to English key by key. Plurals follow i18next: `key_one`, `key_other`, and `key_many` in Italian.

## Install, upgrade and removal

Admin only, from Settings → Plugins. The mechanics are in [ADR 0022](adr/0022-runtime-plugin-install.md); this is what the admin and the plugin author see.

**Catalog.** The core searches the npm registry (`TANSU_NPM_REGISTRY`, default the public registry) for packages with the keyword `tansu-plugin`, and marks those listed in this repository's `verified.json`, which only humans edit. Unverified plugins carry a warning.

`GET /api/_tansu/plugins/catalog` (admin only) answers `{ plugins, fetchedAt, stale }`: each plugin's `name`, `description` (or null), the registry's latest `version`, `verified`, and the `installed` version (or null), verified ones first. The search is npm's `/-/v1/search?text=keywords:tansu-plugin`, which Verdaccio also serves; a package must also list the keyword itself, and at most 1,000 are read. The answer is cached for 15 minutes. When a refresh fails, the last list comes back with `stale: true`; with no list yet, `502 registry_unreachable`.

`verified.json` sits at the repository root as `{ "packages": ["<package name>", ...] }` and ships in the image, so a mark changes with a release. Without the file nothing is verified; a malformed file is logged and verifies nothing.

**Install or upgrade.**

1. The admin picks a package and a version. The core resolves it to an exact version and reads its manifest from the registry metadata, without installing.
2. It checks `engines.tansu`, the manifest schema, `runtimes`, and whether every `requires` can be satisfied. It shows the plugin's kind, the contracts it provides and requires, and the trust statement: the plugin will run with full access to the instance's data.
3. On confirmation: snapshot of the plugin lockfile, `npm install --ignore-scripts` of the exact version, a scan that rejects native code (`.node` files, `binding.gyp`, `gypfile`), for a theme the same check as `tansu theme check` ([theming](theming.md#tansu-theme-check)), a database backup.
4. Restart. The new code loads; its pending migrations run.

The dialog lives in Settings → Plugins: an Install button on each catalog row, Upgrade on a row whose installed version is older than the registry's latest, and a field for a package the catalog does not list. It first runs the dry run, `POST /api/_tansu/plugins/install/check` (admin only), with the same body as the install. The dry run installs nothing, works while a change waits for its restart, and answers `{ package, version, installed, installable, reason, plugin }`:
- `version` is the exact version the request resolves to, and `installed` is the version this instance runs, or null.
- `installable` and `reason` are what the install's step 2 would decide.
- `plugin` (null for an invalid manifest) holds `pluginId`, `kind`, `engines`, `enginesSatisfied`, `provides`, and `requires` as `{ contract, satisfied }`.

The dialog shows all this with the trust statement, then installs on confirmation. After the 202 it polls `GET /api/_tansu/plugins` (admin only), which lists what the running process loaded as `{ package, pluginId, version, source, state, reason }`. It reports one of three outcomes:
- installed, when the new process runs the version asked for;
- disabled, with the loader's reason;
- rolled back, when the server went away and came back without that version, because the supervisor restored the previous plugins.

The install itself is `POST /api/_tansu/plugins/install` (admin only) with `{"name": "<package>", "version": "<version, range or dist-tag>"}`; `version` defaults to `latest`. The name must be a registry package name: URLs, paths, git and file specs are refused with `422 validation`. Other answers:

| Status | `error.code` | Meaning |
|---|---|---|
| 202 | | Installed; the body names the package, the exact version and the plugin id, and the server restarts. |
| 404 | `not_found`, `version_not_found` | The registry has no such package, or no version matching the request. |
| 409 | `change_pending` | Another change is running or waits for its restart. |
| 422 | `plugin_rejected` | A check in step 2 failed, before install, or the installed package does not match the registry metadata (rolled back). |
| 422 | `native_code` | The scan found native code; rolled back. |
| 422 | `theme_rejected` | A theme failed `tansu theme check`; the message lists the first five problems; rolled back. |
| 422 | `page_css_rejected` | The package's `ui.css` is missing or fails `checkPageCss`; the message lists the first five problems; rolled back. |
| 500 | `backup_failed`, `rollback_failed` | The backup failed (rolled back), or the rollback itself failed. |
| 502 | `registry_unreachable`, `registry_error`, `install_failed` | The registry could not be read, or npm failed (rolled back). |

On disk, under `<data>/plugins`: `.previous/` holds the snapshot, `.pending.json` the change the next boot must confirm, `.npm-cache/` the cache the offline rollback uses. npm itself runs in the supervisor, which the server asks over its IPC channel: the server may not start processes ([ADR 0029](adr/0029-server-permission-profile.md)). The server asks for the restart by exiting with code 75; run without the supervisor, it simply stops.

**Uninstall** removes the package and keeps the plugin's tables and settings, so a reinstall finds its data. Settings lists leftover tables with their size.

Settings → Plugins lists every loaded plugin, standard ones marked, each with Disable or Enable; third-party ones also have Uninstall. `POST /api/_tansu/plugins/uninstall` (admin only), with `{"name": "<package>"}`, takes the same path as an install: snapshot, `npm uninstall`, backup, the `.pending.json` marker (with `"action": "uninstall"`), then a 202 and the restart. If the server then fails to boot twice, the supervisor restores the snapshot. It answers:
- `422 standard_plugin` for a standard plugin, which ships with the image;
- `404 not_installed` for a package npm did not install under `<data>/plugins`;
- otherwise the install's codes, with `uninstall_failed` in place of `install_failed`.

**Disable and enable.** `POST /api/_tansu/plugins/disable` and `POST /api/_tansu/plugins/enable` (admin only), with `{"pluginId": "<id>"}`, store the admin's switch as the plugin's own setting (owner = plugin id, key `disabled`), answer 202 and restart; no npm, no backup, no marker. The next boot records the plugin as disabled with the reason `disabled by an admin`, and `GET /api/_tansu/plugins` marks it `disabledByAdmin`. The switch shares the installer's one-change slot. They answer:
- `200` with `restarting: false` when the plugin is already as asked;
- `409 required`, with the plugin ids in `dependents`, when a ready plugin `requires` a contract that only this plugin provides: disable those first;
- `409 change_pending` while another plugin change runs or waits for a restart;
- `404 not_found` for a plugin this process did not load; `422 validation` for an invalid id.

A switch never fails the boot, even for a standard plugin: a plugin whose `requires` lost its provider to a switch is disabled with the reason `requires <contract>, whose provider an admin disabled`, standard or not, where a broken provider would fail the boot. Uninstalling keeps the switch with the rest of the plugin's settings; purge removes it.

**Purge** is separate and explicit: after a backup, it drops the plugin's tables, its migration records and its settings. It needs the plugin to be uninstalled first.

`GET /api/_tansu/plugins/leftovers` (admin only) lists every plugin id the database knows (from `_tansu_plugins`, `_tansu_migrations` and `_tansu_settings`) that this process did not load. Each entry comes with its tables, their row counts and sizes (from SQLite's `dbstat`, or null where the build lacks it), and whether it left settings. A plugin's tables are those with its prefix (see Tables), minus those with the longer prefix of another known plugin, so purging `yahoo` never touches `yahoo-prices`.

`POST /api/_tansu/plugins/purge`, with `{"pluginId": "<id>"}`, answers:
- `409 installed` for a plugin this process loaded, ready or disabled;
- `404 not_found` when nothing is left of it;
- `500 backup_failed` when the backup fails, and then nothing is dropped.

Otherwise it drops the tables and deletes the plugin's migration records, settings and `_tansu_plugins` row in one transaction.

**Upgrades of the standard plugins** come with the image: a new Tansu version ships new standard plugin versions, and their migrations run at the next boot after a backup.

## Safe mode

If the server does not reach `/ready` after a plugin change, the supervisor retries once, then restores the previous lockfile with an offline `npm ci` and boots again. When the server reaches `/ready`, the change is confirmed and the marker removed. If the boot after the rollback also fails, the supervisor writes `<data>/plugins/.safe-mode.json` (the change from the marker and the server's last 50 output lines, each cut to 1000 characters) and starts the server in **safe mode**, with `TANSU_SAFE_MODE=1`:

- every third-party plugin is recorded as disabled with the reason `not loaded in safe mode`, before any of its code runs; the core and the standard plugins load. A standard plugin whose `requires` only a third-party plugin provided is disabled too, with the reason `requires <contract>, whose provider safe mode skipped`, instead of failing the boot;
- the shell shows admins a banner with the plugin named in the change and the last lines, from `GET /api/_tansu/safe-mode` (admin only). Each JSON line goes through the logger's redaction again (rule 29) before it leaves the server;
- Settings → Plugins offers to disable or uninstall it. Either asks for a restart (exit code 75), and the supervisor then starts the server normally and deletes the record.

A safe-mode server that fails to boot keeps backing off, still in safe mode. Without a pending change there is no rollback and no automatic safe mode: the supervisor keeps backing off.

An admin can also force safe mode with `TANSU_SAFE_MODE=1` ([operations](operations.md)), for a plugin that breaks the server some time after its install. The banner then names no change, and safe mode lasts until the variable is unset.

## Versioning

| Surface | Declared by | Checked |
|---|---|---|
| Core compatibility | `engines.tansu` | at catalog, install and boot |
| Contracts | the major in each id (`@1`) | at boot, by contract resolution |
| UI kit for custom pages | `ui.sdk` | before mounting a page |
| Manifest schema | `tansu.manifest` | at install and boot |
| Declarative spec | `"spec": 1` in each file | at install and boot |

## Testing a plugin

`npm create tansu-plugin` starts a plugin with these tests already written; [the plugin guide](plugin-guide.md) walks through it.

`@tansuhq/sdk/testing` provides a harness: an in-memory SQLite with the plugin's migrations applied, a fixed clock, a fake instance, fake providers for required contracts, and a request helper for routes. A provider imports the contract's conformance suite from `@tansuhq/contracts/conformance` and runs it against its implementation (rule 20): `conformanceSuite("greeting@1").cases`, each run with `harness.provided("greeting@1")`, as [`greeting-provider`'s test](../plugins/greeting-provider/test/provider.test.ts) does. Fixtures are synthetic.

```ts
import { createHarness } from "@tansuhq/sdk/testing";
import plugin from "../src/index.ts";

const harness = await createHarness({
  dir: new URL("..", import.meta.url).pathname, // the package root: manifest and migrations
  plugin,
  providers: { "asset-balances@1": { accounts: () => [] } }, // a fake for every `requires`
});
const response = await harness.request("/goals"); // /api/p/<id>/goals, as an admin unless `user` says otherwise
harness.close();
```

The harness follows the core's rules without importing it (the SDK is MIT, the core AGPL): contracts must be known, every `requires` needs a fake, every `provides` must be registered during setup, contract calls validate input and output and fail with the same `ContractError` (code `invalid_input`, `invalid_output` or `provider_failed`) as on a server, routes get the default role rules, settings (`config` and `config.changed`) are checked against `config.schema.json` as the server checks them before storing, and a package without a valid `engines.tansu` is refused as the loader refuses it. A test in `apps/server` runs one fixture through the harness and the real loader and fails on any difference. It also gives a test what a server keeps to itself: `sql` for raw queries, `clock.set` and `clock.advance`, `provided(contractId)` for the plugin's own implementation, `dispatch` for events, `emitted`, `logs`, `runJob(name)` to run a job at the clock's time, `nextRun(name)` for when a server would run it next, `runTool(name, input)` to run an MCP tool as `/mcp` would, and `runExport()` and `runImport(data)`, which check tables and files as the server does. `api.schedule` checks names and cadences as the core does. `api.http.fetch` applies the server's rules around the `fetch` a test passes, and rejects when it passes none.

`await checkTableOwnership(dir)` is rule 19 as a function: it reads the plugin's migrations and the sources under `src/`, and returns every table, index, view or trigger name without the plugin's prefix. `verify` runs it for every standard plugin. It reads names, not data flow: a name built at run time escapes it.

`await checkSpecRoutes(harness, dir)` asks every route that the declarative pages and widgets name, and returns a line for each that would fail when somebody opens the page: a `data` or `options` path that does not answer 200 to the page's lowest role, a form whose method and path no route takes, a handler that breaks on an empty form. It sends each form as an empty JSON object, so give it a harness of its own. It does not read the shape of an answer.
