<p align="center">
  <img src=".github/assets/logo.svg" width="96" height="96" alt="Tansu logo: a wardrobe on a light wood tile">
</p>

<h1 align="center">tansu</h1>

<p align="center"><em>Your finances, kept at home. Add a drawer for anything.</em></p>

Tansu (箪笥) is the Japanese chest of drawers, and *tansu yokin* is money kept at home rather than in a bank. Tansu is a self-hosted, plugin-based personal finance dashboard: a small core hosts plugins, the way Homebridge hosts accessory plugins.

> **Status: pre-alpha.** Tansu is being designed in the open. Nothing runs yet; the architecture, the decisions and the plan are in [`docs/`](docs/).

## What it will be

- **Your data stays on your hardware.** One instance serves one household. The project runs no cloud service and collects no telemetry; the only outbound traffic comes from plugins you install, such as a price feed or your spreadsheet.
- **Everything financial is a plugin.** Expenses, income, debts, investments, net worth and financial independence ship as standard plugins, and anyone can add a drawer of their own without touching the core.
- **Your spreadsheet stays yours.** If you keep your finances in Excel or Google Sheets, Tansu reads your layout through a mapping instead of asking you to adopt ours.
- **One `docker run`.** Everything lives in one volume; upgrades keep your data and your plugins.
- **International.** English and Italian UI, any base currency, and country packs for tax and pension rules (Italy first).

## Quick start

Not yet. The first runnable build is the walking skeleton of [Phase 1](docs/roadmap.md).

## Documentation

- [Architecture overview](docs/architecture/overview.md)
- [Architecture decisions](docs/adr/README.md)
- [Plugin API](docs/plugin-api.md) and [contracts](docs/contracts/v1.md)
- [Security model](docs/security-model.md)
- [Operations](docs/operations.md): configuration and environment variables
- [Roadmap](docs/roadmap.md)

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md). Every commit carries a DCO sign-off; there is no CLA. Never put real financial data in an issue, a fixture or a screenshot.

## Licence

The core, the app and the standard plugins are licensed under the [GNU AGPL v3](LICENSE). The plugin SDK, the contracts, the UI kit, the CLI and the default theme will be MIT. Third-party plugins that talk to Tansu only through the SDK and contracts will be free to choose any licence, through an additional permission under the AGPL ([ADR 0026](docs/adr/0026-plugin-licence-exception.md)). The name "Tansu" is covered by [TRADEMARK.md](TRADEMARK.md).

## Credits

The temporary logo uses the `wardrobe` icon from [Lucide](https://lucide.dev), under the ISC License (see [`.github/assets/LICENSE-lucide.txt`](.github/assets/LICENSE-lucide.txt)).
