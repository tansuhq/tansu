/** The colour modes the default theme ships (`docs/theming.md`). */
export type ColourMode = "light" | "dark";

/** The part of `window.matchMedia`'s result this module uses. */
export interface ModeQuery {
  readonly matches: boolean;
  addEventListener(type: "change", listener: (event: { matches: boolean }) => void): void;
  removeEventListener(type: "change", listener: (event: { matches: boolean }) => void): void;
}

export const DARK_QUERY = "(prefers-color-scheme: dark)";

/**
 * Sets `data-mode` on `root` from the system colour scheme and keeps it in step
 * when the system setting changes. Returns a function that stops following it.
 */
export function followColourScheme(root: HTMLElement, query: ModeQuery): () => void {
  const apply = (dark: boolean): void => {
    root.dataset.mode = dark ? "dark" : "light";
  };
  const onChange = (event: { matches: boolean }): void => apply(event.matches);
  apply(query.matches);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
