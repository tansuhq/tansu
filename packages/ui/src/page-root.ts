// The document around a custom page, which the shell changes: the theme, the
// mode and the language are attributes of its root.

/** The UI's language; English without a document, as in a test. */
export const pageLanguage = (root: HTMLElement | undefined = globalThis.document?.documentElement): string =>
  root?.lang || "en";

/** Calls `report` whenever the shell changes the theme, the mode or the language. Returns what stops it. */
export function watchRoot(
  report: () => void,
  root: HTMLElement = document.documentElement,
  Observer: typeof MutationObserver = MutationObserver,
): () => void {
  const observer = new Observer(report);
  observer.observe(root, { attributes: true, attributeFilter: ["data-mode", "data-theme", "lang"] });
  return () => observer.disconnect();
}
