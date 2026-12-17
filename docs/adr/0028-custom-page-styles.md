# 0028. Custom pages ship their own scoped stylesheet

- Status: accepted
- Source: issue #59, slice M2-25 (#95); option 1 accepted by the maintainer on 2026-12-17
- Date: 2026-12-17

## Context

The shell compiles Tailwind 4 from its own sources (`apps/web/src/styles.css`), so a custom page's utility classes ([ADR 0023](0023-custom-page-loading.md)) take effect only when the shell happens to use the same ones. The greeting consumer's page gets away with it because it sticks to `flex`, `gap-2` and `text-2xl`; a real page, such as the simulator planned for M6, will not.

Whatever fixes it must keep four things true:

- **Tokens only** ([ADR 0010](0010-theming.md), rule 18): a page uses `bg-surface`, never `#fff`. `@tansuhq/ui/tokens.css` clears Tailwind's palette, radii and shadows, so a utility exists only for a token.
- **The page cannot restyle the shell.** Not a security boundary: a custom page already runs with the shell's privileges and the CSP allows inline style attributes ([ADR 0004](0004-trust-model.md), `docs/security-model.md`). It is about accidents: a plugin built against an older `@tansuhq/ui` must not change how the sidebar looks.
- **The CSP stays as it is**: `style-src 'self'` already allows a same-origin stylesheet.
- **The plugin output stays plain files any bundler can produce**, as ADR 0023 chose over module federation.

## Evidence

Built on 2026-12-17 in this repository with Vite 8.4.4, `@tailwindcss/vite` 4.3.5 and `greeting-consumer`'s page, after adding classes the shell does not use (`grid-cols-[2fr_1fr]`, `tabular-nums`, `bg-surface-sunken`, `p-7`).

**Option 1, a stylesheet per plugin.** One extra CSS entry in the plugin's Vite build:

```css
@reference "tailwindcss/theme.css";
@reference "@tansuhq/ui/tokens.css";
@source "./src/pages";
@layer utilities {
  [data-tansu-plugin="greeting-consumer"] {
    @tailwind utilities;
  }
}
```

| Check | Result |
|---|---|
| Size | 1.99 kB, 0.66 kB gzip, for 13 utilities. |
| Classes only the page uses | All present: `.grid-cols-\[2fr_1fr\]`, `.tabular-nums`, `.bg-surface-sunken`, `.p-7`. |
| Scoping | Every utility is nested under the scope selector, e.g. `[data-tansu-plugin=…] .p-7`. |
| Tokens | Referenced, not emitted: `background-color: var(--color-surface-sunken)`. No `:root` block, so the plugin cannot override a theme's values. |
| Preflight | Absent (`@reference` and `@tailwind utilities` only). |
| Outside the scope | One `@layer properties` rule resets Tailwind's private `--tw-*` properties on `*`, plus `@property` rules for them: the same declarations the shell's stylesheet already carries. |

The spike used a per-page scope; the recommendation below scopes per plugin, which changes only the selector.

**Option 2, one stylesheet compiled by the server.** Not built; costs read from the installed packages. The server would need `tailwindcss`, `@tailwindcss/node` and their native binaries at run time: `@tailwindcss/oxide` (3.0 MB) and `lightningcss` (9.6 MB) on linux-x64. Both have WebAssembly builds; I did not measure them.

**Option 3, components only.** Nothing to build: forbid utilities in pages.

## Decision

Option 1, with these details:

- **One stylesheet per plugin**, not per page: a plugin's pages share layout helpers, and the shell then links one file. The manifest gains an optional `ui.css` path (for example `"ui": { "css": "dist/pages/pages.css", … }`), served like the page modules at `/plugins/<id>/<version>/…`.
- **Scope**: the shell renders every custom page inside `<div data-tansu-plugin="<id>">`, and the plugin's stylesheet nests its utilities under that selector. Specificity rises by one attribute, so inside the page the plugin's own utilities win over the shell's identical ones, and outside it they match nothing.
- **Loading**: the shell adds a `<link rel="stylesheet">` for `ui.css` the first time it mounts one of that plugin's pages, before mounting it, and leaves it in place. A stylesheet that fails to load does not stop the page: it renders unstyled, which the error boundary need not catch.
- **Authoring**: `@tansuhq/ui` exports the two `@reference` lines as `@tansuhq/ui/page.css`, and the `create-tansu-plugin` template (M2-21, #91, which waits for this decision) carries the CSS entry, so an author writes the scope once. The token mapping is fixed at the plugin's build; renaming or removing a token utility is therefore a `@tansuhq/ui` major, which `ui.sdk` already guards.
- **A check at install**, also run by `npm run verify` on `plugins/`: the declared stylesheet parses, every style rule is under the plugin's scope (the `--tw-*` reset above is the only exception), and it contains no `url()`, no `@import`, no `@font-face` and no literal colour (hex, colour functions, named colours), so an arbitrary value like `bg-[#f00]` is refused as rule 18 refuses it in the shell. It reuses the CSS parser the theme check (#90) brings. Because pages run trusted code, the check protects consistency, not secrets; it is cheap, and it catches the accidental case.

## Alternatives rejected

- **Option 2, the server compiles one stylesheet at boot or install.** It keeps a single copy of each utility and always the shell's current token mapping. But it puts about 13 MB of native code into the runtime, which works against running the server under `node --permission` without `--allow-addons` ([ADR 0004](0004-trust-model.md), #130); it makes a Tailwind failure an install or boot failure; it needs each plugin's class list (the server could scan the built page modules, since class names survive as string literals, but that is a convention to keep); and the result is one global stylesheet, so one plugin's classes apply everywhere. The 2 kB a plugin saves is not worth it.
- **Option 3, pages use `@tansuhq/ui` components only.** Safest, and nothing to build, but it rules out the layout a custom page exists for: a page that fits the kit should have been a declarative spec ([ADR 0009](0009-plugin-ui.md)). It would also need a gate on plugins' `className` strings, which is harder to hold than a check on a CSS file.
- **Tailwind's `prefix()`** instead of a scope selector (`gc:flex`). Isolates as well, but authors write every class differently from the shell's and from the docs, and a missing prefix fails silently.
- **CSS `@scope`.** It would express the same thing natively, but the attribute selector already does the job and Tailwind flattens the nesting at build, so the served file holds plain selectors any browser reads; `@scope` would add a browser-support question for no gain.
- **Tailwind in the browser** (`@tailwindcss/browser`). Ships the compiler to every client and generates styles at run time; no.

## Consequences

- `docs/plugin-api.md` replaces "A page's Tailwind classes are not compiled yet" with how to build `ui.css`; the manifest schema gains `ui.css`; the shell's custom-page mount gains the wrapper and the link. The install check touches the plugin pipeline, so that PR needs a human merge.
- A plugin's stylesheet duplicates utilities the shell already has, about 2 kB per plugin.
- Plugins carry their token mapping from build time. A theme still changes how they look, because the values come from the theme's custom properties at run time; only the names are fixed.
- The `create-tansu-plugin` template gains Tailwind as a dev dependency.
