// `@tansuhq/ui/page`: what a plugin's custom page (ADR 0023) needs before it
// shows anything: its words, and the language and theme the shell gives it. The
// shell's import map does not have it: each page bundles its own copy.
export { type Ask, askPlugin, type Fetch, Refused } from "./page-request.ts";
export { pageLanguage, watchRoot } from "./page-root.ts";
export {
  type Dictionaries,
  loadStrings,
  type Strings,
  type Translate,
  translator,
  watchStrings,
} from "./page-strings.ts";
