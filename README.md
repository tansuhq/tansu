<p align="center">
  <img src=".github/assets/logo.svg" width="96" height="96" alt="Tansu logo: a wardrobe on a light wood tile">
</p>

<h1 align="center">tansu</h1>

<p align="center"><em>Your finances, kept at home. Add a drawer for anything.</em></p>

Tansu (箪笥) is the Japanese chest of drawers, and *tansu yokin* is money kept at home rather than in a bank. Tansu is a self-hosted, plugin-based personal finance dashboard: a small core hosts plugins, the way Homebridge hosts accessory plugins.

> **Status: pre-alpha.** The walking skeleton runs: the core boots in Docker, sets up an administrator, loads plugins, shows their pages, widgets and settings, and installs plugins from an npm registry. There are no finance features yet: the only plugins are two toy ones that exercise the plugin system. The architecture, the decisions and the plan are in [`docs/`](docs/).

## What it will be

- **Your data stays on your hardware.** One instance serves one household. The project runs no cloud service and collects no telemetry; the only outbound traffic comes from plugins you install, such as a price feed or your spreadsheet.
- **Everything financial is a plugin.** Expenses, income, debts, investments, net worth and financial independence ship as standard plugins, and anyone can add a drawer of their own without touching the core.
- **Your spreadsheet stays yours.** If you keep your finances in Excel or Google Sheets, Tansu reads your layout through a mapping instead of asking you to adopt ours.
- **One `docker run`.** Everything lives in one volume; upgrades keep your data and your plugins.
- **International.** English and Italian UI, any base currency, and country packs for tax and pension rules (Italy first).

## Try the walking skeleton

There is no published image yet, so build it from this repository (Docker with Compose):

```sh
git clone https://github.com/tansuhq/tansu.git
cd tansu
docker compose up --build
```

Open http://localhost:7070. On first boot Tansu asks for the administrator's username and password, the base currency, the language, the number format and the time zone. Anyone who can reach the port before that form is sent can become the administrator, so finish setup before exposing the instance.

Everything Tansu writes lives in the `tansu-data` volume: the database, its backups and the installed plugins. Configuration is a handful of `TANSU_*` environment variables, listed in [operations](docs/operations.md).

Installing a plugin has no screen yet: an administrator calls `POST /api/_tansu/plugins/install` ([plugin API](docs/plugin-api.md#install-upgrade-and-removal)). Tansu checks the manifest, installs the package with npm and no install scripts, rejects native code, backs up the database and restarts; if the new plugin keeps the server from starting, the previous plugins come back.

## Documentation

- [Architecture overview](docs/architecture/overview.md)
- [Architecture decisions](docs/adr/README.md)
- [Writing a plugin](docs/plugin-guide.md), the [plugin API](docs/plugin-api.md) and [contracts](docs/contracts/v1.md)
- [Security model](docs/security-model.md)
- [Operations](docs/operations.md): configuration and environment variables
- [Roadmap](docs/roadmap.md)

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md). Every commit carries a DCO sign-off; there is no CLA. Never put real financial data in an issue, a fixture or a screenshot.

## Licence

The core, the app and the standard plugins are licensed under the [GNU AGPL v3](LICENSE). The plugin SDK, the contracts, the UI kit, the CLI and the default theme will be MIT. Third-party plugins that talk to Tansu only through the SDK and contracts will be free to choose any licence, through an additional permission under the AGPL ([ADR 0026](docs/adr/0026-plugin-licence-exception.md)). The name "Tansu" is covered by [TRADEMARK.md](TRADEMARK.md).

## Credits

The temporary logo uses the `wardrobe` icon from [Lucide](https://lucide.dev), under the ISC License (see [`.github/assets/LICENSE-lucide.txt`](.github/assets/LICENSE-lucide.txt)).
