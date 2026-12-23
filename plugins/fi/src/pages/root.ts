import { type ChartColours, chartColours } from "@tansuhq/ui";
import { pageLanguage } from "@tansuhq/ui/page";
import { ROLES } from "@tansuhq/ui/spec";

/** What the page takes from the document around it: the theme's colours and the UI's language. */
export type Root = { colours: ChartColours; language: string };

/** Blank colours and English without a document, as in a test. */
export function readRoot(root: HTMLElement | undefined = globalThis.document?.documentElement): Root {
  const style = root && getComputedStyle(root);
  return {
    colours: chartColours((property) => style?.getPropertyValue(property) ?? "", ROLES),
    language: pageLanguage(root),
  };
}
