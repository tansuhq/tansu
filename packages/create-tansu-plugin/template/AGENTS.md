# AGENTS.md

This package is a plugin for [Tansu](https://github.com/tansuhq/tansu), a self-hosted personal finance dashboard. Tansu loads it into its server and gives it an `api`; the plugin adds tables, routes, pages and jobs. Its id is `__PLUGIN_ID__`.

## The loop

```sh
npm test            # the plugin on an in-memory Tansu: a second or two, run it after each change
npm run build       # dist/, which is what Tansu loads
npm run validate    # the manifest, the files it names, the pages, the settings and the English texts
```

Done means that all three pass and that you have looked at the plugin in a running Tansu. From a clone of the Tansu repository that has been built, `npm run try-plugin -- <this folder>` installs it in a scratch instance and prints a password to sign in with; `--demo` adds an invented household for the contracts to answer from.

## Where things go

| To change | Edit |
|---|---|
| A table | a new file in `migrations/`, and `src/schema.ts` to match |
| A route, a job, an MCP tool, a contract | `src/index.ts`, or a file it imports |
| A page or a Home widget as data | a file in `ui/`, `tansu.ui` in `package.json`, the texts in `locales/` |
| A page in React | `src/pages/`, `tansu.ui.pages` in `package.json`, `build.lib.entry` in `vite.config.ts` |
| A setting | `config.schema.json`, the texts in `locales/` |

The notes are an example. Replace them with the plugin's own subject, and delete what it does not need: [what to delete with each part](https://github.com/tansuhq/tansu/blob/main/docs/plugin-guide.md#take-parts-away).

## Rules

Tansu refuses the plugin, or shows wrong figures, when one of these is broken.

- Money is a whole number of minor units (cents), never a float: `1234` is €12.34. Round a derived amount with `roundMinor` from `@tansuhq/contracts`. Rates are fractions: `0.26` is 26%.
- Months are `"YYYY-MM"` and dates `"YYYY-MM-DD"`, in the instance's time zone. Take today from `api.clock`, never from `new Date()`.
- A published migration never changes, not even a comment: a later change goes in the next number. Before the first publish you may edit it, then start the scratch instance again with `--fresh`.
- Every table is named `__PLUGIN_PREFIX___…`. Another plugin's data comes only through a contract, never from its tables.
- Several writes that belong together go in `api.transaction`, where only the database is awaited. Never call `api.db.transaction`: it commits too early.
- `setup` registers, and nothing registers after it. Read contracts and `api.config` in a route, a job or a listener: during `setup` the first are not there yet, and a value kept from the second misses the user's next change.
- Nothing from `node:*`, no environment variables, no files: use `api.http.fetch`, `api.config` and `api.db`. Tests may use Node.
- Every text on screen is a key, `__PLUGIN_ID__:<path>`, with its words in `locales/en.json`. A spec holds no HTML and no colour values.
- `GET` answers a viewer and changes nothing. Every other method needs an editor; `requireRole("admin")` raises a route further.
- Check on the server whatever a form sends, also when the form checks it.
- Log no amounts, names or tokens, and put only invented data in tests, screenshots and issues.
- Native modules and install scripts do not work: the installer refuses the first and never runs the second.

## Traps

- `sum()` from Drizzle gives a string and a raw `` sql<number>`…` `` a BigInt, whatever the type says. Write `` sql<number>`sum(${table.amount})`.mapWith(Number) ``.
- `writeRoutes` answers `POST`, `PATCH` and `DELETE` on one path. A form that sends `PUT` meets a 404.
- `api.contracts.get` is typed `unknown`, and is `null` when nobody provides an optional contract. Answer `{ "unavailable": "<key>" }` then, and the page says why the block is empty.
- A misspelt id in `optional` looks like a contract that nobody provides. The test harness refuses an id it does not know, `validate` does not.
- `npm run validate` does not run the plugin. That each page's routes answer is what `checkSpecRoutes` in `test/plugin.test.ts` checks: keep that test.

## Reference

- [The guide](https://github.com/tansuhq/tansu/blob/main/docs/plugin-guide.md): recipes for editable rows, contracts, MCP tools and jobs.
- [The plugin API](https://github.com/tansuhq/tansu/blob/main/docs/plugin-api.md): the manifest, `api`, storage, settings, the harness.
- [The declarative spec](https://github.com/tansuhq/tansu/blob/main/docs/ui/declarative-spec.md): each block, and what its route has to answer.
- [Contracts](https://github.com/tansuhq/tansu/blob/main/docs/contracts/v1.md): what other plugins offer, and what they accept.
- Without the network, the types are in `node_modules/@tansuhq/{sdk,contracts,ui}/dist/src/*.d.ts`, with comments.
