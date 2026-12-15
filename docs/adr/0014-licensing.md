# 0014. AGPL for the product, MIT for what plugin authors build on

- Status: accepted; its open question is settled by [ADR 0026](0026-plugin-licence-exception.md)
- Source: founding brief, D14
- Date: 2026-12-15

## Context

Tansu should stay free for the households that run it, including when someone hosts a modified version for others. Plugin authors and themers, on the other hand, should be able to build on Tansu's SDK without legal friction.

## Decision

- **AGPL-3.0-only:** the core, the server, the web app and the standard plugins. `LICENSE` at the repository root.
- **MIT:** `@tansuhq/sdk`, `@tansuhq/contracts`, `@tansuhq/ui`, the CLI and plugin template, and the default theme. Each MIT package has its own `LICENSE` file, and the `license` field of every `package.json` matches its package. A CI check enforces the match from Phase 1.
- **Contributions** come under the [Developer Certificate of Origin](https://developercertificate.org/), checked in CI. No CLA.
- **The name** is governed by [TRADEMARK.md](../../TRADEMARK.md), which the maintainer owns.
- **Dependencies** must have a licence compatible with the package they enter: permissive only in MIT packages, AGPL-compatible in AGPL ones. A CI licence check enforces this from Phase 1.

## Alternatives rejected

- **MIT or Apache everywhere.** A hosted, modified Tansu could keep its changes closed; the AGPL's network clause is what prevents that.
- **GPL-3.0.** No network clause: a hosted modification would not have to be shared.
- **Source-available licences** (BSL, SSPL, Elastic). Not open source; they deter contributors and rule out the managed hosts that [ADR 0016](0016-hostability.md) wants to welcome.
- **A CLA.** Friction for contributors and an asymmetry the project does not need: it has no plan to relicense.

## Open question: plugins that run inside the AGPL server

The brief makes the SDK and contracts MIT so that plugin authors can choose their licence. The SDK's licence alone may not achieve that. A third-party plugin is loaded into the AGPL server's process and calls into it; the FSF's reading of the GPL family treats a plugin that shares the main program's address space and exchanges function calls with it as forming a single combined work with it. Under that reading, a plugin distributed for use with Tansu would have to be AGPL-compatible whatever licence its SDK carries.

Options, for the maintainer:

1. **Add an additional permission** under section 7 of the AGPL to the core's licence notice: an explicit exception allowing plugins that interact with the core only through the public SDK and contracts to be distributed under any licence. This is the established way to say what the brief intends.
2. **State the opposite:** plugins must be AGPL-compatible. Simple and consistent, but contrary to the brief's intent.
3. **Say nothing** and leave authors to their own reading. Not recommended: uncertainty deters exactly the authors the MIT SDK is meant to attract.

Recommendation: option 1, with the exception's text reviewed by someone qualified in licensing before the first release. Until then, CONTRIBUTING.md tells plugin authors that an AGPL-compatible licence is the safe choice. This is a decision for the maintainer, tracked as `needs-human`; nothing in v1's code depends on it.

## Consequences

- Every `package.json` carries a `license` field that a check compares with the package's `LICENSE` file.
- MIT packages may depend only on permissively licensed packages, so `@tansuhq/ui` cannot import AGPL code from `apps/web`; shared UI code moves into the MIT package instead.
- Changes to `LICENSE` files and `TRADEMARK.md` need a human merge.
