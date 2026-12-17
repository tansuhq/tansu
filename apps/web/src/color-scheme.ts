/** The colour modes the default theme ships (`docs/theming.md`). */
export type ColourMode = "light" | "dark";

/** The part of `window.matchMedia`'s result this module uses. */
export interface ModeQuery {
  readonly matches: boolean;
  addEventListener(type: "change", listener: (event: { matches: boolean }) => void): void;
  removeEventListener(type: "change", listener: (event: { matches: boolean }) => void): void;
}

export const DARK_QUERY = "(prefers-color-scheme: dark)";

/** The mode to show: the system's when the theme declares it, else one the theme has. */
export function modeFor(dark: boolean, modes: readonly ColourMode[]): ColourMode {
  if (dark && modes.includes("dark")) return "dark";
  if (modes.includes("light")) return "light";
  return modes[0] ?? "light";
}

/**
 * Sets `data-mode` on `root` from the system colour scheme, among the modes
 * the active theme declares (`modes`), and keeps it in step when the system
 * setting changes. Returns a function that stops following it.
 */
export function followColourScheme(
  root: { dataset: DOMStringMap },
  query: ModeQuery,
  modes: () => readonly ColourMode[] = () => ["light", "dark"],
): () => void {
  const apply = (dark: boolean): void => {
    root.dataset.mode = modeFor(dark, modes());
  };
  const onChange = (event: { matches: boolean }): void => apply(event.matches);
  apply(query.matches);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
