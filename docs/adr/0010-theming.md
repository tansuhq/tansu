# 0010. Theming in three layers; themes are data

- Status: accepted
- Source: founding brief, D10
- Date: 2026-12-15

## Context

The default look is a strong one (square corners, hard ink shadows, thick outlines), and not everyone will want it. Plugin components must follow whatever theme is active without knowing it, and a user must be able to switch themes without a restart.

## Decision

1. **Primitives.** shadcn/ui on Radix, kept close to upstream: structure, behaviour, accessibility. No aesthetic decision lives here.
2. **Semantic tokens.** CSS custom properties for everything aesthetic: colour roles (`--color-good`, `--color-bad`, `--color-ink`, `--color-id-1` … `--color-id-9`, surfaces, text), corner radius, shadow shape, border width, font families, density, chart palette. Tailwind 4's `@theme` maps them to utilities. Components, plugin components included, use tokens only; a test fails on hex colours, hand-written radius classes or inline shadows in component code.
3. **Themes.** A theme plugin (`kind: "theme"`) ships one CSS file of token values for light and dark, its fonts, a chart-palette JSON and a manifest. No JavaScript, so it installs and switches at runtime, per user, with no restart. `tansu theme check` validates a theme: every required token present, WCAG AA contrast on every declared pair.

**Default theme.** The predecessor's neo-brutalist structure (square corners, hard ink shadows with zero blur, 2px ink outlines, colours as roles, its density numbers) with a new palette drawn from the tansu itself: light warm wood, black iron hardware, one accent colour. The palette gets its own design PR, with screenshots on synthetic data, before any component work depends on it, and that PR needs a human merge. The structural rules (square corners, hard shadows) are token values of this theme, not core rules.

The token list and the default theme's numbers are in [docs/theming.md](../theming.md).

## Alternatives rejected

- **A theme as a JavaScript plugin.** It would need a restart to load and would run code for what is data.
- **One Tailwind build per theme.** Switching would mean shipping several CSS builds and reloading the page.
- **CSS-in-JS theming.** Runtime cost on every render, and plugin bundles would need the same library at the same version.

## Consequences

- The token set is a public surface: removing or renaming a token breaks themes and is a major change.
- Charts cannot read CSS variables (ECharts draws its own SVG), so the chart wrapper resolves roles to concrete colours when it builds an option and rebuilds on a theme switch, as the predecessor's does.
- At most nine identity hues; new categories are appended to the colour mapping, never reordered.
