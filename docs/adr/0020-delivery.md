# 0020. Two review gates, then small auto-merged PRs

- Status: accepted
- Source: founding brief, D20
- Date: 2026-12-15

## Context

Most of Tansu is written by an AI coding agent; the maintainer reviews in their spare time. Reviewing every PR would make the maintainer the bottleneck; reviewing none would let early design mistakes compound. Rules that live only in prose do not hold: in an ablation the maintainer ran on another project, prose rules no gate enforced made no measurable difference to the agent's output.

## Decision

- **Gate 0:** the maintainer reviews Phase 0, the foundations on paper: these ADRs, the specs, the roadmap and the process tooling. Phase 0 PRs merge by hand.
- **Gate 1:** the maintainer runs the Phase 1 walking skeleton with `docker compose up` and approves the v1 roadmap. That approval covers every v1 issue derived from it.
- **After gate 1** the agent delivers v1 in small, self-contained PRs (one issue each, under about 400 changed lines of production code) that merge themselves through GitHub auto-merge when the required checks pass.
- **Some areas always need a human merge:** authentication and cryptography, the plugin install and safe-mode pipeline, backup, restore, purge and data-rewriting migrations, licence and trademark files, `verified.json`, `SECURITY.md`, workflow permissions and release workflows, breaking public-surface changes after the first release, and the default theme's palette.
- **State lives in GitHub**: issues, milestones, PRs and CI, never in a conversation.
- **Every PR body** is the commit message on `main`: a summary, a ledger of the decisions taken where the docs were silent, and the cost of the change.
- **Rules become gates.** A reusable lesson becomes a test, a lint rule or a hook; `CLAUDE.md` holds one line per trap with a pointer to the doc. The rules are numbered in [rules-registry.md](../architecture/rules-registry.md).

The process in full is [docs/process.md](../process.md).

## Alternatives rejected

- **Review every PR.** The maintainer becomes the throughput limit, and small PRs wait days for a glance.
- **No gates at all.** Architecture mistakes are cheapest to fix on paper (gate 0) and in a skeleton (gate 1), not after six milestones build on them.
- **Rules in prose only.** See the context.

## Consequences

- The required checks must be strong enough to merge on: `verify`, build, e2e smoke, PR title, DCO and secret scan.
- Hooks block the agent's direct merges and pushes to `main`; a ruleset on `main` blocks everyone's. The hooks guard against mistakes; the ruleset is the control.
- Decisions the agent takes alone are visible in each PR's ledger, so the maintainer can audit them after the fact and reopen any of them.
