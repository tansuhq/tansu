import { type ChartColours, chartColours } from "@tansuhq/ui";
import { ROLES } from "@tansuhq/ui/spec";

// What the page takes from the document around it, which the shell changes:
// the theme's colours and the UI's language.

export type Root = { colours: ChartColours; language: string };

/** Blank colours and English without a document, as in a test. */
export function readRoot(root: HTMLElement | undefined = globalThis.document?.documentElement): Root {
  const style = root && getComputedStyle(root);
  return {
    colours: chartColours((property) => style?.getPropertyValue(property) ?? "", ROLES),
    language: root?.lang || "en",
  };
}

/** Calls `report` whenever the shell changes the theme, the mode or the language. Returns what stops it. */
export function watchRoot(
  report: (root: Root) => void,
  root: HTMLElement = document.documentElement,
  Observer: typeof MutationObserver = MutationObserver,
): () => void {
  const observer = new Observer(() => report(readRoot(root)));
  observer.observe(root, { attributes: true, attributeFilter: ["data-mode", "data-theme", "lang"] });
  return () => observer.disconnect();
}
