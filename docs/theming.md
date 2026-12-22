# Theming

How Tansu looks is data: a theme is a set of token values, installed and switched at runtime. The decision is [ADR 0010](adr/0010-theming.md).

> Status: the token set (`packages/ui/src/tokens.css`) and the default theme (`themes/default`) are in; `verify` runs `tansu theme check themes/default` for tokens, `theme.css` restrictions, contrast and fonts, and the install pipeline runs the same check on every theme it installs.

## Three layers

1. **Primitives.** shadcn/ui components on Radix, kept close to upstream. They own structure, behaviour and accessibility, and no aesthetic decision.
2. **Semantic tokens.** CSS custom properties for everything aesthetic, mapped to Tailwind 4 utilities through `@theme` in `@tansuhq/ui`. Components, plugin components included, use tokens only: a test fails on hex colours, hand-written radius classes or inline shadows in component code (rule 18).
3. **Themes.** A theme plugin sets the tokens' values, for light and dark.

## Tokens

Every token below is required in both modes. Names are public surface: removing or renaming one is a major change of `@tansuhq/ui`.

### Surfaces and text

| Token | Use |
|---|---|
| `--color-background` | The page behind everything. |
| `--color-surface` | Cards, the sidebar. |
| `--color-surface-raised` | Dialogs, popovers, menus. |
| `--color-surface-sunken` | Inputs, table header rows, wells. |
| `--color-text` | Body text. |
| `--color-text-muted` | Secondary text, captions, axis labels. |
| `--color-ink` | Outlines and hard shadows; the main series of a single-series chart. |
| `--color-border-subtle` | Hairlines: table rows, separators. |
| `--color-primary` | The accent, on chrome only: the active nav item, the primary button, the focused tab. Never data, never body text. |
| `--color-primary-text` | Text on `--color-primary`. |
| `--color-focus` | The focus ring. |

### Colour roles

Data colours are roles. The shell resolves them for charts when it builds an option, because ECharts draws with concrete colours, and rebuilds charts on a theme switch.

| Token | Role |
|---|---|
| `--color-good` | Good news: savings, gains, under budget. |
| `--color-bad` | Bad news: losses, over budget. |
| `--color-bad-soft` | A softer warning, and fills behind `bad`. |
| `--color-neutral` | Context: last year, a benchmark, a total. |
| `--color-id-1` … `--color-id-9` | Identity hues for categories, accounts, instruments. |

Nine identity hues is the ceiling: past nine, items share `--color-neutral`, because more hues stop being distinguishable. Items take hues by creation order, so a new category is appended and existing colours never move. Dark mode uses its own steps of the same hues, not the same values.

### Shape

| Token | Use |
|---|---|
| `--radius-sm`, `--radius-md`, `--radius-lg` | Corner radii. |
| `--border-width` | Card and control outlines. |
| `--border-width-strong` | Overlays: dialogs, popovers. |
| `--border-width-hairline` | Table rows, separators. |
| `--shadow-color` | Shadow colour. |
| `--shadow-blur` | Shadow blur; `0` gives a hard offset shadow. |
| `--shadow-sm`, `--shadow-md`, `--shadow-lg`, `--shadow-xl` | Offsets of the four shadow tiers: small controls, cards, a lifted pressable, overlays. |
| `--press-lift`, `--press-depth` | How far a pressable moves on hover (up, onto a larger shadow) and on press (down, onto no shadow). `0` turns the mechanic off. |

### Type and density

| Token | Use |
|---|---|
| `--font-sans` | UI text. |
| `--font-display` | Page titles and KPI values. |
| `--font-mono` | Code and identifiers. |
| `--space-card` | Card padding. |
| `--space-gap` | Gap between grid blocks. |
| `--control-height` | Buttons and inputs. |

Figures always use tabular numerals (`font-variant-numeric: tabular-nums`), whatever the font, so columns of amounts align.

### Charts

A theme's `palette.json` holds what charts need beyond the roles:

```json
{
  "light": { "axisLine": "#…", "gridLine": "#…", "tooltipBackground": "#…", "areaOpacity": 0.25 },
  "dark":  { "axisLine": "#…", "gridLine": "#…", "tooltipBackground": "#…", "areaOpacity": 0.35 }
}
```

## Theme plugins

A theme is a plugin with `kind: "theme"` and no code:

```
tansu-theme-example/
  package.json   # "tansu": { "manifest": 1, "id": "example", "kind": "theme", "locales": "locales", "theme": { … } }
  theme.css
  palette.json
  fonts/*.woff2
  locales/en.json, locales/it.json   # the theme's display name
```

```json
"theme": {
  "css": "theme.css",
  "palette": "palette.json",
  "fonts": ["fonts/display-latin.woff2", "fonts/sans-latin.woff2"],
  "modes": ["light", "dark"]
}
```

**What `theme.css` may contain:** custom-property declarations in `:root` (light) and `:root[data-mode="dark"]`, and `@font-face` rules whose `src` points at the theme's own `fonts/`. Nothing else: no other selectors, no `@import`, no `url()` outside the package. CSS can read the page through selectors and leak it through `url()`, so a theme that is "data only" must be restricted to declarations. The install pipeline and `tansu theme check` parse the file and reject anything else.

**Switching** is per user, in Settings → Appearance, open to every role. The catalog (`GET /api/_tansu/ui`) lists each ready theme plugin with its `theme.css` URL and modes; the choice is stored per user (`GET` and `PUT /api/_tansu/me/preferences/theme`, `{"version": 1, "theme": "<id>"}`). The shell links the theme's stylesheet after its own, so the theme's custom properties win, removes the previous theme's link once the new one has loaded, then sets `data-theme` and `data-mode` on the root. Charts watch both attributes and rebuild. No restart, no reload. A choice whose plugin is gone, disabled or uninstalled, reads as the default theme. The mode follows the system among the modes the theme declares: a light-only theme stays light on a dark system.

Not built yet: an instance default set by the admin (every user starts on the shell's theme), and a `theme-color` meta that follows the theme.

## `tansu theme check`

Validates a theme before publishing, and runs at install:

- every required token present in every declared mode, with a value that parses (a colour, a length, a number);
- `theme.css` restricted as above; every font file present;
- fonts: WOFF2 only (by extension and by its `wOF2` signature), at most 512 KiB each and 2 MiB together, a licence file (`LICENSE…`, `OFL…` or `COPYING…`) in each folder that holds them, and every `@font-face` `url()` listed in `theme.fonts`;
- WCAG 2.2 AA contrast on every declared pair, in each mode:

| Foreground | Background | Minimum |
|---|---|---|
| `--color-text`, `--color-text-muted` | each surface and the background | 4.5:1 |
| `--color-primary-text` | `--color-primary` | 4.5:1 |
| `--color-good`, `--color-bad`, `--color-neutral`, `--color-ink`, each `--color-id-*` | `--color-surface` | 3:1 (graphical objects) |
| `--color-focus` | `--color-background`, `--color-surface` | 3:1 |

## The default theme

`themes/default` (MIT). Its structure carries over from the predecessor; its palette is new.

**Structure** (token values, not core rules):

| Token | Value |
|---|---|
| radii | `0` everywhere: square corners |
| `--border-width` | 2px |
| `--border-width-strong` | 3px |
| `--border-width-hairline` | 1px |
| `--shadow-blur` | `0`: hard ink shadows |
| `--shadow-sm`, `-md`, `-lg`, `-xl` | 3px, 4px, 5px, 8px |
| `--press-lift`, `--press-depth` | 2px (onto the 5px shadow), 3px (to no shadow) |
| `--space-card` | 16px |

**Palette:** drawn from the tansu itself. Surfaces are light wood, ink is the black of its iron fittings, and the one accent, on chrome only, is indigo, the dye. Dark mode is the same wood in shadow, with ink turned light, so that outlines and the main series stay visible.

| | Light | Dark |
|---|---|---|
| background, surface | `#efe5d4`, `#fbf6ec` | `#16120e`, `#211b16` |
| ink, primary | `#1f1b18`, `#2f4a80` | `#d9cbb5`, `#a3b8e8` |
| good, bad | `#2f7a4c`, `#8f1f18` | `#86d3a2`, `#e2665a` |

The nine identity hues, in order: teal, brick, moss, blue, persimmon, plum, ochre, violet, leaf. The order is chosen, not decorative: neighbours in a stack or a pie are the pairs a reader has to tell apart. A test measures it in both modes (`packages/cli/test/default-palette.test.ts`): neighbours are at least 15 apart in OKLab (times 100) and at least 8 with red or green cones missing; any two hues are at least 10 and 6 apart. Good and bad differ in lightness too, for the same reason. Changing a hue means passing that test again.

**Fonts:** self-hosted (Fontsource packages), latin subsets precached by the PWA, others loaded on demand.

## Rules for component authors

These apply to the shell, `@tansuhq/ui` and custom pages.

- Tokens only: no hex, no `rounded-*` with a fixed value, no inline shadow (rule 18).
- Every tappable element has both `hover:` and `active:` states; pressables use the lift and press tokens.
- Text inputs are at least 16px on coarse pointers, or iOS zooms the page; never cap the viewport's zoom.
- `--color-primary` is for chrome. A low-contrast accent (a yellow, say) never carries text or a thin line.
- Charts go through the `@tansuhq/ui` chart wrapper, which applies the roles and the chart rules ([declarative spec](ui/declarative-spec.md#chart)).
