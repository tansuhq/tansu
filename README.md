<p align="center">
  <img src=".github/assets/logo.svg" width="96" height="96" alt="Tansu logo: a wardrobe on a light wood tile">
</p>

<h1 align="center">tansu</h1>

<p align="center"><em>Your finances, kept at home. Add a drawer for anything.</em></p>

Tansu (箪笥) is the Japanese chest of drawers, and *tansu yokin* is money kept at home rather than in a bank. Tansu is a self-hosted, plugin-based personal finance dashboard: a small core hosts plugins, the way Homebridge hosts accessory plugins.

> **Status: getting ready for 1.0.0.** Everything below works; nothing is published yet, so for now you [build it from this repository](#try-it). The [roadmap](docs/roadmap.md) says what is left.

<p align="center">
  <img src="docs/assets/screenshots/home.png" width="860" alt="Home, with widgets from several plugins: net worth, spending this month, progress to independence, net worth by month, spending by category, income and spending by month">
</p>

## Why Tansu

- **Your data stays on your hardware.** One instance serves one household. The project runs no cloud service and collects no telemetry. What goes out: a daily look at whether a new version exists, which you can turn off; the plugin catalog when you open it; and what the plugins you turn on need, such as prices or your own spreadsheet.
- **Everything financial is a plugin.** The core handles people, plugins, jobs and backups, and knows nothing about money. Anyone can add a drawer without touching it.
- **Your spreadsheet stays yours.** Tansu reads the layout you already have, instead of asking you to adopt one.
- **One container, one volume.** An upgrade keeps your data and your plugins, and takes a backup first.
- **English and Italian**, one base currency of your choice, and country packs for tax and pension rules, Italy first.

## What is in it

Ten plugins come with Tansu. Each can be switched off.

| Plugin | What it does |
|---|---|
| Expenses | A log with your own categories and recurring expenses, analysed by month, category and merchant. |
| Income | What comes in, by source and month. With expenses, a diagram of where the money goes. |
| Net worth | Accounts by class with a balance a month, and the sum of what every plugin says you own and owe. |
| Debts | A loan's instalments worked out from its terms, early repayments included; a credit card's balance by hand. |
| Investments | Purchases, sales, dividends and fees; value, cost, gain, time-weighted return and falls from the peak. |
| Independence | Your life simulated month by month after work ends, with sliders for the assumptions. [The model](plugins/fi/docs/model.md) lists what it simplifies, and in which direction. |
| Italian rules | IRPEF, capital gains, the contributory pension and pension funds, for the simulator. Without a country pack it runs with no taxes and no pensions, and says so. |
| Files | A CSV file read in the browser and imported after a preview. |
| Google Sheets | A sheet read every hour, or once if you want to leave it behind, and a copy of your data written to protected tabs. Tested only against invented answers so far. |
| Yahoo prices | Daily closes. Installed switched off: Yahoo's terms do not allow automated collection without its permission, so an administrator reads the notice and decides. |

Around them:

- **More plugins from npm.** Settings → Plugins shows a package's contracts and what trusting it means before it installs. No install scripts run, native code is refused and the database is backed up first. If the server does not start with the new plugin, the previous set comes back.
- **People.** An administrator, editors and viewers, by invite link. Passwords, passkeys, TOTP with recovery codes, or a trusted header from a proxy such as Authelia.
- **Backups.** Before every plugin change and upgrade; every day, week or month if you turn that on; and copied to a second folder if you name one. Download and restore of the whole database; export of each plugin's data as CSV and JSON.
- **AI assistants.** One that speaks MCP, such as Claude, can read what you see and answer questions about it, with a token you make and can revoke. It changes nothing. What it reads goes to the company that runs it. [How to connect one](docs/mcp.md).
- **A look of your own.** Home is a grid you arrange. Light and dark, themes as plugins, installable as an app.

| | |
|---|---|
| ![The Home grid while it is being arranged: each widget has buttons to move, resize and remove it](docs/assets/screenshots/home-arrange.png) | ![Settings, Plugins: the ten plugins that come with Tansu, with their settings and a button to disable each](docs/assets/screenshots/settings-plugins.png) |
| Arranging Home: buttons, keyboard or drag | The plugins that come with Tansu |
| ![The expense analysis: this month and last month against a year before, spending by month and by category, and a diagram of income flowing into categories and savings](docs/assets/screenshots/analysis-light.png) | ![The expense analysis in the dark scheme](docs/assets/screenshots/analysis-dark.png) |
| Where the money goes, by month and category | Dark scheme, from the system setting |
| ![The expense log: filters by period and category, a form to add an expense, and the table](docs/assets/screenshots/expenses-log.png) | ![The income page: last month against a year before, income by month and kind, a form to add an entry, and the table](docs/assets/screenshots/income.png) |
| The expense log, with its filters and form | Income by month and kind, with its entries |
| ![The net-worth overview: net worth and liquid assets against a year before, assets, debts and net worth by month, assets by class, and the table of accounts](docs/assets/screenshots/net-worth.png) | ![The debts page: what is still owed, what was paid this month, the balance up to the last instalment, a form to add a debt, and the table](docs/assets/screenshots/debts.png) |
| Net worth, assets by class and every account | Debts, up to the last instalment |
| ![The portfolio: its value, gain, return and distance from the peak, value and cost by month, what it is made of, and its falls](docs/assets/screenshots/investments.png) | ![The investment transactions: a form to add one and the table of purchases, sales and dividends](docs/assets/screenshots/investments-log.png) |
| The portfolio, its return and its falls | Every purchase, sale and dividend |
| ![The independence page: a slider for each assumption, progress to independence, how long the assets last, and what the household owns month by month](docs/assets/screenshots/independence.png) | ![Further down the independence page: what pays for each year after work, and the assets against their target](docs/assets/screenshots/independence-years.png) |
| Independence: assumptions and answers | What pays for each year after work |
| ![Settings, Backups: the schedule, the list of backups and the export](docs/assets/screenshots/settings-backups.png) | |
| Backups, export and restore | |

## Try it

The image is published with version 1.0.0. Until then, build it from this repository (Docker with Compose):

```sh
git clone https://github.com/tansuhq/tansu.git
cd tansu
docker compose up --build
```

Open http://localhost:7070 and finish the setup before anyone else can reach the port: whoever sends that form first becomes the administrator, unless `TANSU_SETUP_CODE` asks for a code. The [quick start](docs/quick-start.md) goes on from there: the first expense, `https` with a proxy, upgrades, restoring a backup and moving to another machine.

Everything Tansu writes lives in the `tansu-data` volume: the database, its backups and the installed plugins. Configuration is a handful of `TANSU_*` environment variables, listed in [operations](docs/operations.md). Passkeys need `TANSU_PUBLIC_URL` with `https` (or `http://localhost`).

## Write a plugin

A plugin is an npm package: a manifest, SQL migrations, routes, and pages described as JSON or written in React. The [plugin guide](docs/plugin-guide.md) starts from a template that already works, and the [plugin API](docs/plugin-api.md) is the reference. The template, [`create-tansu-plugin`](packages/create-tansu-plugin), is not on npm yet: until the first release, `npm run new-plugin` makes the same plugin [from a clone](docs/plugin-guide.md#before-100-or-against-a-change-of-tansus-own). Every new plugin carries an `AGENTS.md`, and [a skill](.claude/skills/tansu-plugin/SKILL.md) guides an AI agent through the whole work.

## Documentation

- [Quick start](docs/quick-start.md): install, first steps, upgrade, restore, move
- [Architecture overview](docs/architecture/overview.md)
- [Architecture decisions](docs/adr/README.md)
- [Writing a plugin](docs/plugin-guide.md), the [plugin API](docs/plugin-api.md) and [contracts](docs/contracts/v1.md)
- [Security model](docs/security-model.md)
- [Operations](docs/operations.md): configuration and environment variables
- [Hosting Tansu for others](docs/hosting.md)
- [Connecting an AI assistant](docs/mcp.md)
- [Theming](docs/theming.md)
- [Roadmap](docs/roadmap.md)

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md). Every commit carries a DCO sign-off; there is no CLA. Never put real financial data in an issue, a fixture or a screenshot.

## Licence

The core, the app and the standard plugins are licensed under the [GNU AGPL v3](LICENSE). The plugin SDK, the contracts, the UI kit, the CLI, `create-tansu-plugin` and the default theme are MIT. Third-party plugins that talk to Tansu only through the SDK and contracts will be free to choose any licence, through an additional permission under the AGPL ([ADR 0026](docs/adr/0026-plugin-licence-exception.md)). The name "Tansu" is covered by [TRADEMARK.md](TRADEMARK.md).

## Credits

The temporary logo uses the `wardrobe` icon from [Lucide](https://lucide.dev), under the ISC License (see [`.github/assets/LICENSE-lucide.txt`](.github/assets/LICENSE-lucide.txt)).
