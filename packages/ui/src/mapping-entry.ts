import en from "./mapping/locales/en.json" with { type: "json" };
import it from "./mapping/locales/it.json" with { type: "json" };
import type { Strings } from "./page-strings.ts";

// `@tansuhq/ui/mapping`: the wizard the connectors for files and sheets share
// (ADR 0008). Each page bundles its own copy, and names this package's
// `src/mapping` among its stylesheet's sources.

export { BUTTON, Card, Check, Choice, CONTROL, Labelled, type Option } from "./mapping/controls.tsx";
export { startDraft, type Table, unmapped } from "./mapping/draft.ts";
export { MappingEditor } from "./mapping/MappingEditor.tsx";
export { MappingPreview, ProblemList } from "./mapping/MappingPreview.tsx";

/** The wizard's own words, for `translator` under the name `mapping`; the language asked for, then English. */
export const mappingStrings = (language: string): readonly Strings[] => (language.startsWith("it") ? [it, en] : [en]);
