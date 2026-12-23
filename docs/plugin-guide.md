# Writing a plugin

This guide starts a plugin from the template and walks through each piece of it. [The plugin API](plugin-api.md) is the reference: when this guide and the reference disagree, the reference wins.

## Start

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

## What you get

```
package.json            npm metadata and the "tansu" manifest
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

A page or widget under `ui/` is JSON: blocks that read the plugin's routes (`data.path`, relative to `/api/p/<id>/`) and send forms to them. It holds no HTML, no code and no colours, and every string is an i18n key with an `en` and an `it` entry. [The declarative spec](ui/declarative-spec.md) lists the blocks and what each route has to answer. Add a widget to `ui.widgets` and every user can place it on Home.

## A custom page

When a declarative page isn't enough, a page can be a React module that `vite build` turns into `dist/pages/<page>.js`. It shares the shell's React and `@tansuhq/ui`, so it must leave them as bare imports, which `vite.config.ts` already does. Keep its logic in plain functions, like `loadCount`, so a test can call them without a browser.

Its classes come from `src/pages/pages.css`, built to `dist/pages/pages.css` and named in `ui.css`. Tailwind writes only the utilities the page uses, nested under `[data-tansu-plugin="<id>"]`, so they never reach the shell or another plugin. The stylesheet may use the shell's tokens, but literal colours, `url()` and `@import` are refused at install ([ADR 0028](adr/0028-custom-page-styles.md)).

## Settings and languages

`config.schema.json` describes the settings form. Each setting names its label, its help text and the lowest role that may change it. A route reads the current values from `api.config`, which follows a saved change without a restart. `locales/en.json` is required. Add `it.json` and any other language beside it: a missing key shows its English text.

## Tests

`@tansuhq/sdk/testing` runs the plugin as a server would. It applies the migrations to an in-memory SQLite, gives the plugin a fixed clock, and checks roles, settings and contract calls by the server's rules. `harness.request("/notes", { user })` calls a route as a given user, and `harness.sql` reads the tables directly. [Testing a plugin](plugin-api.md#testing-a-plugin) lists the rest. Fixtures are made up: never put real financial data in a test.

## Publish and install

`npm run build`, then `npm run validate`, then `npm publish`. Keep the `tansu-plugin` keyword so the catalog finds the package. An administrator installs it from Settings → Plugins. The installer checks the manifest, refuses native code, never runs install scripts, backs up the database and restarts; if the plugin keeps the server from starting, safe mode brings back the previous set ([Install, upgrade and removal](plugin-api.md#install-upgrade-and-removal)).
