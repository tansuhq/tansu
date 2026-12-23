<p align="center">
  <img src=".github/assets/logo.svg" width="96" height="96" alt="Tansu logo: a wardrobe on a light wood tile">
</p>

<h1 align="center">tansu</h1>

<p align="center"><em>Your finances, kept at home. Add a drawer for anything.</em></p>

Tansu (箪笥) is the Japanese chest of drawers, and *tansu yokin* is money kept at home rather than in a bank. Tansu is a self-hosted, plugin-based personal finance dashboard: a small core hosts plugins, the way Homebridge hosts accessory plugins.

> **Status: pre-alpha.** The platform, the finance plugins, the connectors to files and spreadsheets, read-only access for AI assistants and the preparation of the first release are done; nothing is published yet. Tansu boots in Docker, signs people in, installs plugins from npm, schedules jobs and backups, and draws whatever pages, widgets and settings its plugins declare. Five finance plugins keep expenses, income, investments, what the household owns and what it owes; one can fetch market prices, one knows the Italian tax and pension rules, and one simulates financial independence from what the others know. Two connectors bring rows in from CSV files and Google Sheets. The screenshots are on synthetic data. The [roadmap](docs/roadmap.md) says what comes next. The architecture, the decisions and the plan are in [`docs/`](docs/).

<p align="center">
  <img src="docs/assets/screenshots/home.png" width="860" alt="Home, with widgets from several plugins: net worth, spending this month, progress to independence, net worth by month, spending by category, income and spending by month">
</p>

## What it will be

- **Your data stays on your hardware.** One instance serves one household. The project runs no cloud service and collects no telemetry; the only outbound traffic comes from plugins you install, such as a price feed or your spreadsheet.
- **Everything financial is a plugin.** Expenses, income, debts, investments, net worth and financial independence ship as standard plugins, and anyone can add a drawer of their own without touching the core.
- **Your spreadsheet stays yours.** If you keep your finances in Excel or Google Sheets, Tansu reads your layout through a mapping instead of asking you to adopt ours.
- **One `docker run`.** Everything lives in one volume; upgrades keep your data and your plugins.
- **International.** English and Italian UI, any base currency, and country packs for tax and pension rules (Italy first).

## What already works

The core and the shell have no finance in them: each feature exists so that the finance plugins can rely on it.

- **Cash flow.** The expenses plugin keeps a log, editable categories and recurring expenses, and analyses them by month, category and merchant. The income plugin keeps what comes in by source and month. With both, a diagram shows income flowing into categories and savings.
- **Net worth and debts.** The net-worth plugin keeps accounts by class, with a balance a month, and sums what every plugin says the household owns, minus what it owes. The debts plugin works out a loan's instalments from its terms, up to the last one, and keeps a credit card's balance by hand. An early repayment lowers the instalments that follow.
- **Investments.** The investments plugin keeps instruments, purchases, sales, dividends and fees, and works out the portfolio's value, cost and gain, its time-weighted return and its falls from the peak. Prices are entered by hand, or come from a price plugin. The one for Yahoo Finance is installed switched off: Yahoo's terms do not allow automated collection without its permission, so an administrator reads the notice and decides.
- **Independence.** The independence plugin simulates your life month by month after work ends: spending, loans, taxes on what you sell, the pension fund and the state pension, up to the month the money runs out. Sliders change the assumptions and the figures follow. The Italian rules (IRPEF, capital gains, the contributory pension, pension funds) come from a separate country pack; without one the simulation runs with no taxes and no pensions, and says so. [The model](plugins/fi/docs/model.md) lists what it simplifies and in which direction.
- **Files and spreadsheets.** You say once which column is the date, the amount or the category, and Tansu reads your layout: a row per entry, a row or a column per month, a tab per month, a block of labels and values. A CSV file is read in the browser and imported after a preview. A Google Sheet is read every hour, or once if you want to leave it behind, through a service account or a script you paste in the sheet; Tansu can also copy its data out to protected tabs. The Google connection has been tested only against invented answers so far.
- **AI assistants.** An assistant that speaks MCP, such as Claude, can read what you see and answer questions about it, with a token you make and can revoke. It changes nothing. What it reads goes to the company that runs it, so none is connected until you do it. [How to connect one](docs/mcp.md).
- **Plugins.** Settings → Plugins searches npm for Tansu plugins, shows a package's manifest, contracts and trust statement before it installs, and restarts into it. Tansu installs with no install scripts, refuses native code and backs up the database first; if the new plugin keeps the server from booting, the previous set comes back, and if that fails too the server starts in safe mode with third-party plugins off. Plugins can be disabled, upgraded, uninstalled and purged.
- **What plugins can draw.** KPI cards, cartesian charts (bars, lines, trend lines), pie, treemap and Sankey charts, tables with paging and row editing, and forms, all declared as data and drawn by the shell; a plugin that needs more ships a custom page with its own stylesheet. Each user arranges their own Home grid and sidebar.
- **What plugins can use.** Contracts between plugins, scheduled jobs in the instance's time zone, an HTTP client with timeouts and size limits, settings forms generated from a JSON schema, write-only secrets that never come back from the API or reach the logs, and export and import hooks.
- **People.** An administrator, editors and viewers, by invite link. Passwords hashed with argon2id, passkeys, TOTP with recovery codes, or a trusted header from an authenticating proxy such as Authelia.
- **Your data.** Daily backups with retention, copied to a second folder if you name one, a copy before every plugin change, a download of the whole database, a restore from it, and a zip export of each plugin's data as CSV and JSON.
- **The shell.** English and Italian, light and dark, per-user theme plugins, and installable as a PWA. The server runs under Node's permission model, writing only to its data folder.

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

To write a plugin, read the [plugin guide](docs/plugin-guide.md). Its template, [`create-tansu-plugin`](packages/create-tansu-plugin), is not on npm yet: until the first release, run it from this repository.

## Documentation

- [Quick start](docs/quick-start.md): install, first steps, upgrade, restore, move
- [Architecture overview](docs/architecture/overview.md)
- [Architecture decisions](docs/adr/README.md)
- [Writing a plugin](docs/plugin-guide.md), the [plugin API](docs/plugin-api.md) and [contracts](docs/contracts/v1.md)
- [Security model](docs/security-model.md)
- [Operations](docs/operations.md): configuration and environment variables
- [Hosting Tansu for others](docs/hosting.md)
- [Connecting an AI assistant](docs/mcp.md)
- [Roadmap](docs/roadmap.md)

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md). Every commit carries a DCO sign-off; there is no CLA. Never put real financial data in an issue, a fixture or a screenshot.

## Licence

The core, the app and the standard plugins are licensed under the [GNU AGPL v3](LICENSE). The plugin SDK, the contracts, the UI kit, the CLI, `create-tansu-plugin` and the default theme are MIT. Third-party plugins that talk to Tansu only through the SDK and contracts will be free to choose any licence, through an additional permission under the AGPL ([ADR 0026](docs/adr/0026-plugin-licence-exception.md)). The name "Tansu" is covered by [TRADEMARK.md](TRADEMARK.md).

## Credits

The temporary logo uses the `wardrobe` icon from [Lucide](https://lucide.dev), under the ISC License (see [`.github/assets/LICENSE-lucide.txt`](.github/assets/LICENSE-lucide.txt)).
