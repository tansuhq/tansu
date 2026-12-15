# 0024. The declarative UI spec

- Status: accepted
- Source: spike S4
- Date: 2026-12-15

## Context

[ADR 0009](0009-plugin-ui.md) makes declarative specs the default way for a plugin to show data. The spike had to settle the format, how a block gets its data from the plugin's endpoints, and how a chart spec reaches the shell's ECharts wrapper without exposing raw ECharts options, whose colours, HTML formatters and animation settings would defeat the theme and the frontend rules.

This spike is a design exercise: its evidence is the predecessor's chart layer (one wrapper, option builders, colour roles) and the failure modes it documents, rather than a measurement.

## Decision

- **Format.** JSON objects validated by zod schemas exported from `@tansuhq/ui`, each with a `type` (`kpi`, `chart`, `table`, `form`, `page`) and a spec version (`"spec": 1`). Specs are data: no HTML, no JavaScript, no functions, no CSS.
- **Text** is an i18n key in the plugin's namespace (`"title": "expenses:widgets.byCategory"`), never a literal string.
- **Data binding.** A block names an endpoint of its own plugin by path (`"data": { "path": "summary/by-category", "params": { "months": 12 } }`); the shell calls `GET /api/p/<id>/<path>` with the params as a query string. Each block type defines the response shape it expects (a chart takes `{ "x": [...], "series": [...] }`), validated before rendering; a mismatch shows the block's error state, not a crash.
- **Charts.** A constrained spec: `line`, `bar`, `area`, `pie`, `sankey`, `treemap`, with stacking, a secondary axis and trend lines as options. Colours are roles (`good`, `bad`, `ink`, `neutral`, `id-1` … `id-9`), and values carry a format (`money`, `percent`, `number`, `month`) rather than a formatter. The shell maps a chart spec onto option builders around its single ECharts wrapper, which applies `animation: false`, disables emphasis on cartesian series and resolves roles to the active theme's colours. No option is passed through.
- **Layout.** A `page` is a grid of blocks with a column span per breakpoint; Home widgets are blocks with a default size.

The full format, with examples, is in [docs/ui/declarative-spec.md](../ui/declarative-spec.md).

## Alternatives rejected

- **Raw ECharts options.** Colours as hex, HTML string formatters (an injection path), per-plugin animation choices, and a host that can never upgrade ECharts without breaking plugins.
- **Vega-Lite.** A rich grammar with its own transforms and colour schemes: a large surface to freeze as public API and a second chart runtime in the bundle.
- **JSX serialised as JSON.** Code in disguise, with every React prop becoming public surface.

## Consequences

- The spec is a public surface under semver; `"spec": 1` lets the shell support an old version while a new one rolls out.
- A plugin that needs a chart the spec cannot express writes a custom page ([ADR 0023](0023-custom-page-loading.md)) and uses `@tansuhq/ui`'s chart components directly.
- The shell owns loading skeletons, errors, empty states and number formatting for every declarative block.
