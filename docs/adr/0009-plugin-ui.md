# 0009. Plugin UI is declarative by default, custom pages are ESM bundles

- Status: accepted
- Source: founding brief, D9
- Date: 2026-12-15

## Context

Most plugin screens are the same few things: a KPI, a chart, a table, a form, a page that arranges them. If every plugin ships its own React code, the app looks different on every page, breaks when the host upgrades a dependency, and every plugin author must learn the host's build. A few screens, such as the FI simulator with live sliders, cannot be described as data.

## Decision

- **Declarative by default.** A plugin describes widgets and pages as JSON-serialisable, zod-validated specs: `kpi`, `chart`, `table`, `form` and `page` (a grid of blocks). Each block's data comes from an endpoint under the plugin's `/api/p/<id>/`. Charts use a constrained spec (line, bar, area, pie, sankey, treemap) with colours as roles, never raw values. Specs contain no HTML and no JavaScript. The format is in [docs/ui/declarative-spec.md](../ui/declarative-spec.md) and [ADR 0024](0024-declarative-spec.md).
- **Custom pages** for what a spec cannot express: an ESM bundle built against `@tansuhq/ui`, with React and the UI kit shared as singletons through an import map ([ADR 0023](0023-custom-page-loading.md)). `@tansuhq/ui` follows strict semver, and a plugin declares the range it was built against.
- **Settings** forms are generated from the plugin's `config.schema.json` (JSON Schema plus UI hints, as in Homebridge) under Settings → Plugins → name. Plugin settings never appear in the sidebar.
- **Navigation.** Each plugin contributes nav entries with a default weight: one page gives a direct item, several give a collapsible group at most two levels deep. Routes are namespaced, `/p/<plugin-id>/<page>`. Users can reorder and hide entries. Home and Settings belong to the core.
- **Home** is a grid of widgets that any plugin can contribute; users choose and arrange them.

## Alternatives rejected

- **Iframes per plugin.** Isolation the trust model does not need ([ADR 0004](0004-trust-model.md)), at the price of duplicated theming and i18n inside each frame and a `postMessage` API to version.
- **Server-rendered HTML fragments.** No interactivity without scripts, and HTML from plugins is exactly what the CSP and the spec rules keep out.
- **Custom React for everything.** Inconsistent pages, and every host upgrade risks breaking every plugin.

## Consequences

- The declarative spec, `@tansuhq/ui` and the config-schema dialect are public surfaces under semver.
- The shell owns fetching, loading states, errors, formatting and colours for declarative blocks, so a plugin's declarative pages follow the theme and the language without plugin code.
- The frontend rules carried over from the predecessor (only pages fetch; charts render through one ECharts wrapper with `animation: false`; colours are roles; tappable elements have `hover:` and `active:` states; text inputs are 16px on touch devices; the PWA never caches `/api`) apply to the shell and to `@tansuhq/ui`, and become gates in Phase 1.
