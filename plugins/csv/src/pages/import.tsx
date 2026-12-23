import { mappingStrings } from "@tansuhq/ui/mapping";
import { type Dictionaries, pageLanguage, translator, watchRoot, watchStrings } from "@tansuhq/ui/page";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createImporter } from "./importer.ts";
import { Page } from "./view.tsx";

// The custom page (ADR 0023): it ties the importer to React and to the shell's language.

const request = (url: string, init?: RequestInit) => globalThis.fetch(url, init);

export default function ImportPage() {
  const [importer] = useState(() => createImporter(request));
  const state = useSyncExternalStore(importer.subscribe, importer.state, importer.state);
  const [language, setLanguage] = useState(() => pageLanguage());
  const [strings, setStrings] = useState<Dictionaries>({});

  useEffect(() => watchRoot(() => setLanguage(pageLanguage())), []);
  useEffect(() => void importer.start(), [importer]);
  // A rejected row's reason is in the words of the plugin that refused it.
  const { outcome } = state;
  const reasons = outcome?.kind === "written" ? outcome.rejected.map(({ reason }) => reason.split(":")[0]) : [];
  const plugins = [...new Set(["csv", ...reasons])].join(" ");
  useEffect(() => watchStrings(request, plugins.split(" "), language, setStrings), [plugins, language]);

  const t = strings.csv ? translator("csv", { ...strings, mapping: mappingStrings(language) }) : null;
  return <Page {...{ state, importer, language, t }} />;
}
