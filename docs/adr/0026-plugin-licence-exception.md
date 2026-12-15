# 0026. Plugins may carry any licence: an additional permission under AGPL section 7

- Status: accepted
- Source: the maintainer's answer to the open question in ADR 0014
- Date: 2026-12-15

## Context

[ADR 0014](0014-licensing.md) makes the SDK, the contracts and the UI kit MIT so that plugin authors choose their own licence, and left one question open. A third-party plugin runs inside the AGPL server's process, and its custom page runs inside the AGPL web app. Under the FSF's reading of the GPL family, that makes the plugin and Tansu one combined work, and a plugin distributed for Tansu would have to be AGPL-compatible whatever licence its SDK carries. The MIT SDK alone does not give authors the choice the brief promises them.

ADR 0014 set the deadline at the first release; the real one comes earlier. Tansu takes contributions under the DCO, without a CLA, so a contributor licenses a change under the terms in force when it lands. A permission added later covers only the code whose authors agree to it, so it must be in force before the first external contribution to an AGPL package.

## Decision

- Tansu grants an additional permission under section 7 of the AGPL: a plugin that is not derived from Tansu's AGPL code, and that talks to Tansu only through the plugin interface, may be distributed and run with Tansu under any licence its author chooses.
- The copyright holders grant it for every AGPL part of Tansu: the core, the server, the web app and the standard plugins.
- The plugin interface is what Tansu publishes for plugins under the MIT licence: `@tansuhq/sdk`, `@tansuhq/contracts`, `@tansuhq/ui`, the manifest format and the declarative UI spec ([plugin API](../plugin-api.md), [contracts](../contracts/v1.md), [UI spec](../ui/declarative-spec.md)). A plugin's custom page bundle is part of the plugin.
- The text of the permission must:
  - leave the AGPL in force for Tansu itself, section 13 included: whoever hosts a modified Tansu still offers its source to the people using it;
  - keep the plugins' source out of Tansu's Corresponding Source;
  - exclude a module that copies or modifies Tansu's AGPL code, or that reaches past the interface into Tansu's internals;
  - say that a modified Tansu may drop the permission (section 7 allows it already; saying so removes doubt).
- The text lives in its own file at the repository root, LICENSE-PLUGIN-EXCEPTION, beside the unmodified AGPL text in [LICENSE](../../LICENSE). Like every licence file, it changes only through a human merge.
- `package.json` keeps `AGPL-3.0-only`. No SPDX exception fits (see below), and npm's licence validator rejects a custom identifier after `WITH`. An expression that leaves out an additional permission understates what users may do; it never overstates it.
- The file lands once someone qualified in licensing has reviewed its text, and before whichever comes first: the first external contribution to an AGPL package, or the first release. Until then, CONTRIBUTING.md tells plugin authors that an AGPL-compatible licence is the safe choice.

## Alternatives rejected

- **Plugins must be AGPL-compatible** (option 2 in ADR 0014). Simple and consistent, but it shuts out closed-source plugins, such as a vendor's own bank connector, and contradicts the brief.
- **Say nothing** (option 3). Each author would weigh the FSF's reading alone, and the uncertainty deters the authors the MIT SDK is meant to attract.
- **A standard exception from the SPDX License List** (version 3.29.0 checked). None names the AGPL, and none fits. `GPL-3.0-interface-exception` has the right shape, but it requires the other modules' source wherever the GPL would require source, so closed plugins stay out. `Universal-FOSS-exception-1.0` limits the permission to open-source licences. `Qt-GPL-exception-1.0` is written around distributing a combined executable, while Tansu's plugins are installed by the user at runtime and reached over a network, the case section 13 covers. `Classpath-exception-2.0` and `Independent-modules-exception` are written for the GPL-2.0 and the LGPL.
- **A `LicenseRef-` or `SEE LICENSE IN` value in `package.json`.** Either hides the AGPL from licence scanners, and npm flags the first as invalid.
- **Relicensing the core under the LGPL or MIT.** It drops the network clause that ADR 0014 chose the AGPL for.

## Consequences

- A plugin author reads one short file to learn their rights. CONTRIBUTING.md, the README and the plugin API point to it once it lands.
- Narrowing the permission later binds only new versions: code already released under it keeps it. Widening it later needs the agreement of every contributor whose code it would cover.
- The licence check planned for Phase 1 (rule 15) compares each package's `license` field with its `LICENSE` file. The exception file is not a package licence and stays out of that comparison.
- A theme is data, not code ([ADR 0010](0010-theming.md)), and needs no permission.
