// The modules the shell shares with custom pages (ADR 0023). Each one is a
// build entry emitted unhashed at /shared/<entry>.js, and the inline import
// map in index.html points the bare specifier there. Adding a specifier is
// a minor change of the plugin surface; removing one is a major.

export const SHARED = [
  { specifier: "react", entry: "react" },
  { specifier: "react/jsx-runtime", entry: "jsx-runtime" },
  { specifier: "@tansuhq/ui", entry: "ui" },
  { specifier: "@tansuhq/ui/spec", entry: "ui-spec" },
  { specifier: "@tansuhq/ui/chart", entry: "ui-chart" },
] as const;

export type ImportMap = { imports: Record<string, string> };

export const sharedUrl = (entry: string) => `/shared/${entry}.js`;

/** The import map the shell's index.html carries inline. */
export function importMap(): ImportMap {
  return { imports: Object.fromEntries(SHARED.map(({ specifier, entry }) => [specifier, sharedUrl(entry)])) };
}

/** The build entries for the shims, keyed by their output name (`shared/<entry>`). */
export function sharedEntries(dir: string): Record<string, string> {
  return Object.fromEntries(SHARED.map(({ entry }) => [`shared/${entry}`, `${dir}/${entry}.js`]));
}
