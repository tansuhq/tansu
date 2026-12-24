# Declarative UI spec

How a plugin describes pages and Home widgets as data, and how the shell renders them. The decision and the alternatives are in [ADR 0024](../adr/0024-declarative-spec.md); custom pages, for what this format cannot express, are in [ADR 0023](../adr/0023-custom-page-loading.md).

> Status: specification, version 1. The zod schemas for `kpi`, `chart`, `table`, `form` and `page` are in `@tansuhq/ui/spec`; the server validates spec files at boot and `tansu plugin validate` before publishing.

## Principles

- **Data, not code.** A spec is JSON: no HTML, no JavaScript, no CSS, no functions, no colour values.
- **The shell owns presentation:** fetching, loading skeletons, empty and error states, number and date formatting, colours, layout breakpoints. A plugin's declarative pages follow the active theme and language without plugin code.
- **Text is translated.** Every string in a spec is an i18n key in the plugin's namespace (`"expenses:pages.log"`). Strings that come from data (a category name, an account name) are user content and are shown as text, never as markup.
- **Strict validation.** Each file is validated against the schema at install and at boot. An invalid spec disables that page or widget, with the error shown to the admin.

## Files

A spec file holds one block. The manifest points to it ([plugin API](../plugin-api.md#manifest)): pages from `ui.pages[].spec`, widgets from `ui.widgets[].spec`. Every file starts with:

```json
{ "spec": 1, "type": "kpi" }
```

`type` is one of `kpi`, `chart`, `table`, `form`, `page`. A Home widget is any block but `page` and `form`.

## Data binding

```json
"data": { "path": "summary/by-category", "params": { "months": 12 } }
```

- `path` is relative to the plugin's own API: the shell calls `GET /api/p/<plugin-id>/<path>` with `params` as the query string. A spec cannot reach another plugin's endpoints, the core's, or another origin.
- A param can be a literal or a reference to a page filter: `{ "filter": "period.from" }`.
- The shell deduplicates identical requests on a page, aborts them on navigation, and refetches every block on the page after a form submits.
- Each block type expects a response shape, below. A response that does not match shows the block's error state and logs the mismatch to the console; it never crashes the page.
- **Degraded data.** An endpoint whose optional contract is missing answers `200 { "unavailable": "<i18n key>" }`; the block shows that message in place of the content.
- **Empty data** (no rows, no series, a `null` KPI value) shows the block's `empty` key, or a generic message. `kpi`, `chart` and `table` take it beside `title`: `"empty": "expenses:empty.month"`.

## Formats

Values arrive raw; the spec says how to show them, and `Intl` does the formatting through `formatValue` in `@tansuhq/ui`. The number locale is the instance's setting, independent of the UI language. A missing value (`null`) shows as `—`.

| Format | Input | Shown as (number locale `it-IT`, base EUR) |
|---|---|---|
| `money` | integer minor units | `12.345,67 €` |
| `money-compact` | integer minor units | `12K €` |
| `percent` | a rate (`0.126`) | `12,6%` |
| `number` | any number; `decimals` 0–6 | `12.345,5` |
| `month` | `YYYY-MM` | `mar 2026` (in the UI language) |
| `date` | `YYYY-MM-DD` | `12/03/2026` |

## Colour roles

Charts name roles, never colours. The shell resolves them against the active theme when it builds the chart and rebuilds on a theme switch ([theming](../theming.md#colour-roles)).

| Role | Use |
|---|---|
| `good`, `bad`, `bad-soft` | Signed meaning: savings, losses, a softer warning. |
| `ink` | The main series of a single-series chart; a line the others are measured against, such as a target. |
| `neutral` | Context: last year, a benchmark, a total. |
| `id-1` … `id-9` | Fixed identities, when a plugin needs a stable hue for something it defines. |
| `identity` | Assign `id-1…id-9` by the item's `order` from the data, so categories keep their colour as new ones are appended. Beyond nine, items share `neutral`. |

## Blocks

### `kpi`

```json
{
  "spec": 1, "type": "kpi",
  "title": "expenses:kpi.thisMonth",
  "data": { "path": "kpi/this-month" },
  "format": "money",
  "good": "down",
  "caption": "expenses:kpi.vsLastYear"
}
```

Response: `{ "value": number | null, "previous"?: number | null }`. With `previous`, the shell shows the change, coloured `good` or `bad` according to `good` (`"up"` or `"down"`: which direction is good news).

### `chart`

```json
{
  "spec": 1, "type": "chart",
  "title": "expenses:charts.monthly",
  "data": { "path": "series/monthly", "params": { "months": 24 } },
  "chart": {
    "kind": "bar",
    "x": { "format": "month" },
    "y": { "format": "money-compact" },
    "series": [
      { "key": "fixed", "label": "expenses:series.fixed", "role": "ink", "stack": "total" },
      { "key": "flexible", "label": "expenses:series.flexible", "role": "neutral", "stack": "total" },
      { "key": "lastYear", "label": "expenses:series.lastYear", "role": "neutral", "kind": "line", "dashed": true }
    ],
    "trend": "fixed"
  }
}
```

| `kind` | Response | Options |
|---|---|---|
| `line`, `bar`, `area` | `{ "x": (string \| number)[], "series": { "key": string, "values": (number \| null)[] }[] }` | per series: `role`, `label`, `stack`, `axis` (`left`/`right`, with `y2` format), `kind` override (`line` over `bar`), `dashed`; chart-level `trend` (a series key that gets a least-squares trend line) |
| `pie` | `{ "items": { "key": string, "label": string, "value": number, "order"?: number }[] }` | `role` (usually `identity`), `format`, `donut` |
| `treemap` | as `pie`, with optional `children` per item, one level deep | `role`, `format` |
| `sankey` | `{ "nodes": { "key": string, "label": string, "order"?: number }[], "links": { "source": string, "target": string, "value": number }[] }` | `role`, `format` |

`label` in a spec is an i18n key; `label` in a response is user data shown as is. The x axis of a cartesian chart is categorical; months go in as `YYYY-MM` strings and are formatted by `x.format`.

Cartesian charts in detail: `y` (and `y2`, for series with `axis: "right"`) is `{ format, decimals? }`; `x` is `{ format? }`. Each series needs `key`, `label` and `role` (any role but `identity`, which is for `pie`, `treemap` and `sankey`); `stack` is a short id. At most 12 series and 1,000 x values; every series in the response has one value (or `null`) per x. A series the response lacks draws empty and is logged. The trend line is dotted, in its series' colour, named "Trend of <series>". The legend shows from two series up, on one row with arrows when it is too long, and cannot hide series. An x axis of 4 to 30 names (text, with no `x.format`) labels each one, slanted and cut to fit. Tooltips are drawn as text, never HTML.

`pie`, `treemap` and `sankey` take `role` (required: `identity`, or one role for every item), `format` and `decimals`; a `pie` also `donut`. `order` in a response is the item's creation order from 1: with `identity`, order 1 is `id-1` and so on, so a colour depends neither on the data's order nor on which items are shown; an item without an order, or past nine, is `neutral`. At most 200 items (or nodes, and 800 links); keys are unique, a treemap's children take their parent's colour, a sankey link joins two different nodes with a value of zero or more, and links take their source's colour. Nothing zooms, drills down or drags. A sankey cuts names longer than 130 pixels and hides one that would cover another; the tooltip has them whole. In a narrow chart a pie shortens its labels; one left with no room disappears with its leader line, and the tooltip still names the slice. Axes, grid and tooltip take `--color-text-muted`, `--color-border-subtle` and `--color-surface-raised`, and text `--font-sans`; charts redraw when `data-mode` changes on the root.

What the shell applies to every chart, whatever the spec says: no animation, no hover emphasis on cartesian series, the theme's axes, grid, legend and tooltip, formatters from the format table (rule 25).

Every chart carries its numbers as a table that only assistive technology meets, named by the chart's title: a row per x value with a column per series, a row per slice, or a line per link. A custom page that draws with `Chart` gets it too.

### `table`

```json
{
  "spec": 1, "type": "table",
  "title": "expenses:tables.transactions",
  "data": { "path": "transactions", "params": { "from": { "filter": "period.from" }, "to": { "filter": "period.to" } } },
  "columns": [
    { "field": "date", "label": "expenses:cols.date", "format": "date", "sortable": true },
    { "field": "merchant", "label": "expenses:cols.merchant" },
    { "field": "category", "label": "expenses:cols.category" },
    { "field": "amount", "label": "expenses:cols.amount", "format": "money", "align": "end", "sortable": true }
  ],
  "sort": { "field": "date", "direction": "desc" },
  "paging": "cursor",
  "edit": { "form": "ui/edit-transaction.form.json" }
}
```

Response: `{ "rows": object[], "nextCursor"?: string | null }`, at most 500 rows. Every row has an `id`. With `paging: "cursor"` the shell passes `cursor` (absent on the first page) and `limit` (50), and shows "load more" while `nextCursor` is a string; these win over `params` of the same name. `paging` defaults to `none`.

- Columns: `field` (a row property), `label`, and optionally `format` and `decimals` (as for `kpi`), `align` (`start` or `end`), `sortable`. At most 12, each `field` once. A cell without a `format` shows a string or number as text and a boolean as yes or no; anything the format cannot read, and any object, shows `—`.
- A column of a fixed set of codes, such as a kind, names them with `values`: the same `{ value, label }[]` as a static select, with i18n labels. A value it does not list shows as it is. Sorting goes by the value, not by its label.
- On a narrow screen a table scrolls sideways and does not wrap into cards: about four short columns fit a phone. Put the ones that matter first; the edit and delete actions come last.
- Sorting: the user sorts by a `sortable` column; `sort` is the initial order and names one of the columns. Client-side for `paging: "none"` (missing values last, text by the UI language's collation), server-side for `cursor`: the shell passes `sort` (the field) and `direction` (`asc` or `desc`) and shows the rows in the order they come.

`edit` opens a form in a dialog, prefilled with the row; `form` is a form file in the package or an inline `form` block, and the server reads a file in at boot like a page's blocks. The form is sent with the row's `id` and `version`; a `2xx` closes the dialog and refreshes the page, and the reload after a `409` closes it too, so the user reopens the fresh row. A row with a `sourceUrl` (written by a connector) is read-only: the shell shows a link to the source instead of the edit action, opened in a new tab, for an `http` or `https` URL without credentials, or for a contract's `source` such as `google-sheets:household`, which becomes that connector's [`/source` route](../plugin-api.md#routes); any other `sourceUrl` shows no action.

`remove` opens a form the same way to delete the row, below the row's cells and a warning that nothing brings it back; its `submit.method` is `DELETE`, its `fields` may be `[]`, and submitting it asks nothing more. A read-only row has neither action.

### `form`

```json
{
  "spec": 1, "type": "form",
  "title": "expenses:forms.add",
  "fields": [
    { "name": "date", "label": "expenses:fields.date", "input": "date", "required": true, "default": "today" },
    { "name": "amount", "label": "expenses:fields.amount", "input": "money", "required": true },
    { "name": "categoryId", "label": "expenses:fields.category", "input": "select", "options": { "path": "categories/options" } },
    { "name": "merchant", "label": "expenses:fields.merchant", "input": "text", "maxLength": 120 }
  ],
  "submit": { "method": "POST", "path": "transactions", "label": "expenses:actions.add" }
}
```

- Inputs: `text`, `textarea`, `number`, `money` (entered in major units, sent as minor units), `percent` (entered as `12,5`, sent as `0.125`), `date`, `month`, `select` (static `options` as `{ value, label }[]` with i18n labels, or `{ path }` returning `{ value, label }[]` of user data), `toggle`.
- Field properties: `name` (the body's key; not `id` or `version`, which the shell sends itself), `label`, `input`, and optionally `required`, `help` (an i18n key), `maxLength` (`text`, `textarea`), `min` and `max` (`number`, `money`, `percent`, in the units sent: minor units, a rate). `options` belongs to a `select` and only to it. `default` is what a new row starts with: `"today"` for a `date`, `"this-month"` for a `month`, both in the instance's time zone, or an option's value for a `select` with static options; an edit form ignores it. At most 24 fields, and at least one unless the submit is a `DELETE`; 100 static options, 1,000 loaded ones.
- What the user types: a number with `.` or `,` before the decimals and no grouping; money with no more decimals than the currency has, converted exactly. The shell checks every field before sending and marks what is wrong with its own `validation.*` messages. An empty optional field is sent as `null`; a toggle is always `true` or `false`; a select sends its option's `value` with its own type.
- The shell sends JSON with `Content-Type: application/json` to `submit.path` under the plugin's API, with `submit.method` (`POST`, `PUT`, `PATCH` or `DELETE`). In an edit form it includes the row's `id` and `version`.
- Responses: `2xx` confirms, starts the form again from its defaults, and refetches every block on the page; `409` says the row changed elsewhere and offers to reload; `422 { "error": { "code": "validation", "fields": { "<name>": "<i18n key>" } } }` marks the fields (the plugin's keys, or the shell's `validation.*`); anything else shows the error's `message`, or a generic one.
- `DELETE` submits ask for confirmation first, except in a table's `remove` dialog, which is one.
- A form is a page block, never a Home widget.

### `page`

```json
{
  "spec": 1, "type": "page",
  "title": "expenses:pages.log",
  "filters": [
    { "id": "period", "input": "month-range", "default": { "last": 12 } }
  ],
  "blocks": [
    { "block": "ui/this-month.kpi.json", "span": { "sm": 12, "md": 6, "lg": 3 } },
    { "block": "ui/monthly.chart.json", "span": { "sm": 12, "lg": 9 } },
    { "block": "ui/transactions.table.json", "span": { "sm": 12 } }
  ]
}
```

- A 12-column grid; `span` per breakpoint, defaulting to full width. Blocks are files in the package, or inline objects.
- `filters`, at most 6, each with its own `id`, appear above the blocks. A block's param takes a filter's value through a reference; a reference to a filter the page lacks disables the page at boot, and `tansu plugin validate` refuses it.

| `input` | References | Properties |
|---|---|---|
| `month-range` | `<id>.from`, `<id>.to`: `YYYY-MM`, both included | `default: { "last": n }`, the last `n` months up to the current one in the instance's time zone; without it the range starts open. `label` is optional ("Period") |
| `select` | `<id>.value`: the option's value | `label` and `options`, static or `{ path }`, as in forms; `default`, an option's value; without it, all |

- Values live in the page's query string under the reference's name (`?period.from=2030-01&category.value=3`), so a link keeps them; a value left out, or one that does not read, is the default, and an empty one is no filter. An empty filter drops the param, so the endpoint must answer without it. Changing a filter refetches the blocks that use it, and a paged table starts again from its first page. The browser's Back leaves the page.
- A block file with a reference can also be a Home widget: Home has no filters, so the param is dropped there.
- A page holds at most 24 blocks.

## Home

Each user arranges their own Home: which widgets it shows, in what order, and at what size. The layout is a list in reading order, `{ "version": 1, "items": [{ "plugin", "widget", "w", "h" }] }`, with `w` from 1 to 12 columns (medium screens and up; small screens stack at full width) and `h` from 1 to 6 rows, each at least the grid's row height and growing with its content. A widget appears at most once, and at most 48 do. The shell flows the list in order, so the order on screen, in the DOM and for the keyboard is one order.

The layout is stored per user (`GET` and `PUT /api/_tansu/me/preferences/home`, any signed-in role, each user only their own). With nothing saved, Home shows every widget in the catalog's order at its manifest `size`. A stored layout that no longer validates reads as nothing saved.

## Installing the shell

The shell is a PWA: a manifest (`apps/web/public/manifest.webmanifest`) and a service worker (`/sw.js`, built from `apps/web/src/pwa/`) let a phone install it and open it without waiting for the network. The worker's routing is one pure function, `routeRequest` in `apps/web/src/pwa/routing.ts`:

- `/api`, `/mcp`, `/health` and `/ready`, any write, and any other origin go to the network untouched: user data and sessions are never cached.
- The shell's own files are precached at install: `index.html` (answering every client-side route), the build's scripts and styles, `/shared/*.js`, the manifest and the icon, and fonts in their latin subset only. Other font subsets are cached the first time a page needs them.
- A plugin's assets are cached by URL, so by the version in their path: the cached copy answers and a fresh one replaces it for the next load, since a plugin under development can change its files without changing its version. Caching a new version drops that plugin's other versions.

Each build bakes into `sw.js` a version that changes with any precached file's content. The browser fetches `sw.js` on every load past the HTTP cache, installs a changed one at once, and drops the older shell's caches: pages already open keep the code they loaded, and the next load is the new shell.

## Versioning

`"spec": 1` is part of every file. Additive changes (a new optional property, a new chart kind, a new format) keep version 1. A change that alters the meaning of an existing file is version 2, and the shell renders both during a transition. The spec is public surface under semver ([plugin API](../plugin-api.md#versioning)).
