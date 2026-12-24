---
name: tansu-plugin
description: Write, change or debug a plugin for Tansu, the self-hosted personal finance dashboard, from the idea to a plugin seen running. Use when the user wants a new Tansu plugin or drawer, a page, widget, connector, country pack or theme for Tansu, or when a Tansu plugin does not load, validate or show what it should.
---

# Write a Tansu plugin

A plugin is an npm package with a manifest, migrations, routes and pages. This skill gives the order of the work. The rules a plugin must keep are in the `AGENTS.md` that the template writes into every plugin: read it as soon as the plugin exists, and follow it over your own habits.

## 1. Choose the place

- **A plugin of the user's own** goes in a folder outside this repository. This is the usual case, and nothing in this repository changes.
- **A plugin that ships with Tansu** goes in `plugins/<id>` and is the maintainer's choice: it needs a `ready` issue. `CLAUDE.md` and `docs/process.md` apply on top of this skill. Start from the neighbour closest to it, and find what else has to name it with `git grep -l plugins/income`.
- **A theme** has no code. Read `docs/theming.md` instead and stop here.

## 2. Settle what it does

Before any code, write down in a few lines, and ask the user only about what you can't decide for them:

1. What does the user want to see or do, on which page, and with which figure at the top?
2. What does the plugin store itself? Look for the rest in `docs/contracts/v1.md`: spending, income, balances, debts, prices and tax rules may already come from another plugin. Reading a contract beats asking the user to type a figure twice.
3. Is each contract needed (`requires`) or an extra (`optional`)? What does the page show without it?
4. The kind: `domain` owns data the user enters, also when it reads contracts too, `analysis` reads contracts, `connector` brings data in through an ingestion contract, `country-pack` holds a country's rules.
5. The id. It names the tables and never changes after the first release.

Prefer declarative pages. Write one in React only for what `docs/ui/declarative-spec.md` can't express, such as sliders that change a chart as they move.

## 3. Create it

Use Node 26. In this clone:

```bash
npm ci --ignore-scripts && npm run build
npm run new-plugin -- ../<id>
cd ../<id> && npm install && npm test && npm run build && npm run validate
```

All of it passes before you change a line. If it doesn't, the clone or Node is the problem, not the plugin. Then read the plugin's `AGENTS.md`, and delete the parts it won't need, by the table in `docs/plugin-guide.md` ("Take parts away").

## 4. Build it in this order

Run `npm test` after each step, with a test written first.

1. **Data:** the migration, then `src/schema.ts` to match.
2. **Figures:** pure functions in their own file, tested with invented numbers, among them an empty list, a refund, a month that is still running and an amount that doesn't divide evenly.
3. **Routes:** each block's route in the shape its section of `docs/ui/declarative-spec.md` asks for. `docs/plugin-guide.md` has recipes for editable rows, contracts, MCP tools and jobs.
4. **Pages:** the specs in `ui/`, the manifest, the words in `locales/en.json`, and in the user's language too.
5. **The rest, if the plugin stores data:** `api.exportData`, so that the user can take their data away and an assistant can read it.

For a signature, read the types in `node_modules/@tansuhq/*/dist/src/*.d.ts` rather than guess.

## 5. See it run

```bash
npm run build && npm run validate        # in the plugin
npm run try-plugin -- ../<id>            # in this clone; keeps running, so start it in the background
```

It prints the address and a password for `admin`. `--demo` fills the standard plugins with an invented household, which a plugin that reads contracts needs. Enter invented data for the rest, then open each page at `/p/<id>/<page>` in a browser, or take a screenshot with Playwright, and look at it: figures, labels, the empty state, a phone's width, and each other language you wrote, with `--fresh --language it`. An edited migration needs `--fresh`.

When the plugin doesn't load, the command ends with the reason. When a block shows an error, ask its route yourself and compare the answer with the spec.

## 6. Finish

- `npm test`, `npm run build` and `npm run validate` pass in the plugin, and you have seen every page.
- The README says what the plugin does and which contracts, settings and services it needs.
- `license` is the user's choice. Until Tansu publishes its plugin exception, a licence compatible with the AGPL is the safe one (`CONTRIBUTING.md`, "Licences").
- Tell the user what you tried and what you didn't. Publishing to npm is theirs to do or to ask for.
