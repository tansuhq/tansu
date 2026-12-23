import { mappingStrings } from "@tansuhq/ui/mapping";
import { type Dictionaries, pageLanguage, translator, watchRoot, watchStrings } from "@tansuhq/ui/page";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createPanel } from "./panel.ts";
import { Page } from "./view.tsx";

// The custom page (ADR 0023): it ties the panel to React and to the shell's language.

const request = (url: string, init?: RequestInit) => globalThis.fetch(url, init);

export default function SheetsPage() {
  const [panel] = useState(() => createPanel(request));
  const state = useSyncExternalStore(panel.subscribe, panel.state, panel.state);
  const [language, setLanguage] = useState(() => pageLanguage());
  const [strings, setStrings] = useState<Dictionaries>({});

  useEffect(() => watchRoot(() => setLanguage(pageLanguage())), []);
  useEffect(() => void panel.start(), [panel]);
  // A rejected row's reason is in the words of the plugin that refused it.
  const reasons = state.links.flatMap(({ report }) => report?.rejected?.first.map(({ reason }) => reason) ?? []);
  const plugins = [...new Set(["google-sheets", ...reasons.map((reason) => reason.split(":")[0])])].join(" ");
  useEffect(() => watchStrings(request, plugins.split(" "), language, setStrings), [plugins, language]);

  const t = strings["google-sheets"]
    ? translator("google-sheets", { ...strings, mapping: mappingStrings(language) })
    : null;
  return <Page {...{ state, panel, language, t }} />;
}
