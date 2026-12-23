# Contributing to Tansu

The design lives in [`docs/`](docs/), and the decisions in [`docs/adr/`](docs/adr/README.md). Read the ADR for the area you want to change before you open a pull request: if you think a decision is wrong, say so in an issue with the evidence, rather than working around it in code.

## Ground rules

- **No real financial data, anywhere.** Not in code, fixtures, issues, pull requests, logs or screenshots: not yours, not anyone's. Tests use synthetic fixtures; demo data comes from the synthetic household generator ([`scripts/demo-data`](scripts/demo-data/household.mjs)). If you report a bug, attach the [diagnostics bundle](docs/operations.md#diagnostics), never your database.
- **English** for code, docs, commits and issues. Every UI string ships in English and Italian.
- **The core knows nothing about finance.** Finance logic belongs in a plugin. See [ADR 0003](docs/adr/0003-plugin-registration.md) and [the plugin API](docs/plugin-api.md).

## Developer Certificate of Origin

Tansu uses the [Developer Certificate of Origin 1.1](https://developercertificate.org/) instead of a CLA. By signing off a commit you certify that you wrote the change, or have the right to submit it under the licence of the package it touches.

Sign off every commit:

```sh
git commit -s -m "fix(expenses): keep the month key as YYYY-MM"
```

This adds a `Signed-off-by: Your Name <you@example.com>` trailer, which must match the commit's author e-mail. The `DCO` check fails otherwise. To sign off commits you already made on your branch:

```sh
git rebase --signoff origin/main
git push --force-with-lease
```

Merge commits (a branch updated from `main`) and commits authored by GitHub Apps such as Dependabot are not checked.

## Pull requests

- **One change per pull request**, small enough to review in one sitting: aim for under about 400 changed lines of production code.
- **The title is the commit subject on `main`**, in [Conventional Commits](https://www.conventionalcommits.org/) form: `type(scope): description`, lower case, imperative, no full stop, at most 72 characters. The scope is a package or plugin id (`core`, `sdk`, `expenses`) or an area (`adr`, `ci`). The `PR title` check enforces this.
- **The body is the commit message on `main`.** The [pull request template](.github/pull_request_template.md) has three parts: a summary with `Closes #N`, the decisions you took where the issue was silent, and the cost of the change. Write it before the merge; it is what the history keeps.
- **Squash merge only.** Branches that fall behind are updated by merging `main` into them, not by rebasing a branch someone else may have pulled.
- **Tests come first.** Each file with logic has a test file; edge cases are tested, not described.
- `npm run verify` is green before every push. It runs the docs, licence and process checks, Biome, the typecheck and the tests with coverage; it grows with the code.

The full delivery process, including which areas always need a human merge, is in [docs/process.md](docs/process.md).

## Licences

| Package | Licence |
|---|---|
| core, server, web app, standard plugins | AGPL-3.0-only ([LICENSE](LICENSE)) |
| SDK, contracts, UI kit, CLI and plugin template, default theme | MIT (a `LICENSE` file in each package) |

The `license` field of every `package.json` matches its package's `LICENSE` file, and CI checks it. A new dependency must have a licence compatible with the package it enters: permissive only in MIT packages, AGPL-compatible in AGPL ones. The list of accepted SPDX ids is in [`scripts/check-licences.mjs`](scripts/check-licences.mjs); adding one is a decision for the PR that needs it.

Plugins you write and publish yourself (`tansu-plugin-*`) build against the MIT SDK and contracts. Tansu will grant such plugins an additional permission under the AGPL, so that a plugin that talks to Tansu only through the SDK and contracts may carry any licence ([ADR 0026](docs/adr/0026-plugin-licence-exception.md)). Until that permission is published at the repository root, an AGPL-compatible licence is the safe choice.

## Contributions written with AI agents

Much of Tansu is written by an AI coding agent under the maintainer's review, following [docs/process.md](docs/process.md). The same rules apply to every contributor, human or agent: tests first, a complete pull request body, and a DCO sign-off by the contributor who submits the change.

The agent signs off its commits as `Claude <noreply@anthropic.com>`. An agent cannot certify the DCO on its own: the maintainer does, by approving the plan the agent works from (the review gates in [ADR 0020](docs/adr/0020-delivery.md)) and by owning the repository it merges into. A change outside that plan reaches `main` only through a human merge.

## Security

Do not open a public issue for a vulnerability. See [SECURITY.md](SECURITY.md).
