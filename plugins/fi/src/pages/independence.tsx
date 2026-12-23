import { useEffect, useRef, useState } from "react";
import {
  type Asker,
  type Changes,
  createAsker,
  type Dictionaries,
  type Outcome,
  outcome,
  watchStrings,
} from "./ask.ts";
import { readRoot, watchRoot } from "./root.ts";
import { Page } from "./simulator.tsx";

// The custom page (ADR 0023). The server computes; the page asks and draws.

const request = (url: string, init?: RequestInit) => globalThis.fetch(url, init);

export default function IndependencePage() {
  const [root, setRoot] = useState(() => readRoot());
  const [strings, setStrings] = useState<Dictionaries>({});
  const [{ answer, failed }, setOutcome] = useState<Outcome>({ answer: null, failed: false });
  const [changes, setChanges] = useState<Changes>({});
  const asker = useRef<Asker | null>(null);

  useEffect(() => watchRoot(setRoot), []);
  useEffect(() => {
    asker.current = createAsker(request, (next) => setOutcome((last) => outcome(last, next)));
    return () => asker.current?.stop();
  }, []);
  useEffect(() => asker.current?.ask(changes), [changes]);
  // The assumptions carry the country pack's own keys, whichever pack it is.
  const plugins = [...new Set(["fi", ...(answer?.assumptions ?? []).map(({ label }) => label.split(":")[0])])].join(
    " ",
  );
  useEffect(() => watchStrings(request, plugins.split(" "), root.language, setStrings), [plugins, root.language]);

  return <Page {...{ answer, failed, changes, root, strings }} onChange={setChanges} />;
}
