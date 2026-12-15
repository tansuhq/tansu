# 0023. Custom pages load through an import map with shared singletons

- Status: accepted
- Source: spike S3
- Date: 2026-12-15

## Context

A custom page ([ADR 0009](0009-plugin-ui.md)) is a plugin-built ESM bundle that the shell mounts at `/p/<plugin-id>/<page>`. It must use the shell's React and `@tansuhq/ui`: a second copy of React breaks hooks, and a second copy of the UI kit breaks theming. It must also load under a strict CSP that allows no inline script without a hash ([ADR 0011](0011-users-and-auth.md)). Plugins are built and published long after the shell, against a semver range of `@tansuhq/ui`.

## Evidence

A minimal repro, built on 2026-12-15 with Vite 8.4.4, `@vitejs/plugin-react` 6.3.1 and React 19.3.1, served by a small Node server with a CSP header, driven by Playwright's Chromium.

**Host.** React ships as CommonJS only, so the host builds one small ESM entry per shared module that re-exports the runtime's named exports (46 for `react`, 3 for `react/jsx-runtime`, 3 for `react-dom/client`), generated from `Object.keys(require(spec))`. Vite's multi-entry build with `preserveEntrySignatures: "exports-only"` keeps those exports and puts React itself in one chunk shared by the shell and the shims. The page declares:

```html
<script type="importmap">{"imports":{"react":"/shared/react.js","react/jsx-runtime":"/shared/jsx-runtime.js","react-dom/client":"/shared/react-dom-client.js"}}</script>
```

The shell mounts a plugin page with `React.lazy(() => import(url))` inside an error boundary.

**Plugin.** A component using `useState` and `useEffect`, built with Vite's library mode as ES, with `react`, `react/jsx-runtime` and `react-dom` external. The output is 0.37 kB and imports the bare specifiers `react` and `react/jsx-runtime`.

**Results**

| Case | Result |
|---|---|
| CSP `script-src 'self' 'sha256-<hash of the import map>'`, externals | Page mounts; two clicks give `count 2`; no console errors. One React instance. |
| Same CSP, plugin bundles its own React (control) | `TypeError: Cannot read properties of null (reading 'useState')`; the shell's error boundary contains it. |
| CSP without the import-map hash, externals | The browser refuses the inline import map; `Failed to resolve module specifier "react"`. |

Module federation was not prototyped (see below).

## Decision

- **The shell publishes an import map** for exactly these specifiers: `react`, `react/jsx-runtime` and `@tansuhq/ui` (with its subpath exports). Plugins never import `react-dom`; mounting is the shell's job.
- **The import map is inline**, generated at build time, and the server adds its `sha256` to the `script-src` of the CSP. Browsers do not load external import maps, so the hash is the only way to keep a strict CSP.
- **A plugin bundle** is plain ESM built by the `create-tansu-plugin` template: Vite library mode, the shared specifiers external, one entry per custom page exporting a default React component. The server serves it same-origin at `/plugins/<id>/<version>/…` from the installed package.
- **Compatibility** is declared, not discovered: the manifest's `ui.sdk` field holds the `@tansuhq/ui` range the plugin was built against. The shell refuses to mount a page whose range excludes its own version and shows the admin why. A React major upgrade is a `@tansuhq/ui` major.

## Alternatives rejected

- **Module federation** (for example `@module-federation/vite`). It solves the same sharing problem with a runtime that negotiates versions, a manifest per remote and plugin-side bundler configuration that authors must get right. An import map is a browser standard with no runtime, and the plugin output stays ordinary ESM that any bundler can produce. Not prototyped, because the standard mechanism already passed every case the spike set out to check.
- **Each plugin bundles React.** The control case shows it breaks.
- **Iframes.** Rejected in [ADR 0009](0009-plugin-ui.md).

## Consequences

- The shell's build emits the shim entries and the import map; a test checks that each shim re-exports every runtime export of the module it wraps, so a React minor that adds an export does not silently hide it.
- `@tansuhq/ui` and the set of shared specifiers are public surface. Adding a specifier is a minor change; removing one is a major.
- Custom pages run with the shell's privileges in the browser. That is consistent with the trust model ([ADR 0004](0004-trust-model.md)); the CSP still keeps out inline and cross-origin script.
