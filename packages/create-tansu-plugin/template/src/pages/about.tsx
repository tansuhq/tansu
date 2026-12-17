import { iconFor, MISSING } from "@tansuhq/ui";
import { useEffect, useState } from "react";

// A custom page (ADR 0023), for what a declarative page cannot show. vite
// builds it in library mode with react and @tansuhq/ui left external, so it
// runs on the shell's copies. Its classes come from pages.css, which the
// shell links and scopes to this plugin's part of the page (ADR 0028).

export type PageProps = { plugin: string; params: Record<string, string> };

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** How many notes there are, as text, or the UI kit's missing-value mark. */
export async function loadCount(fetch: Fetch, signal?: AbortSignal): Promise<string> {
  const response = await fetch("/api/p/__PLUGIN_ID__/kpi/count", {
    credentials: "same-origin",
    headers: { accept: "application/json" },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) return MISSING;
  const body = (await response.json()) as { value?: unknown };
  return typeof body.value === "number" ? String(body.value) : MISSING;
}

/** Loads the count into `report` and returns what cancels it, for an effect's cleanup. */
export function watchCount(fetch: Fetch, report: (text: string) => void): () => void {
  const controller = new AbortController();
  loadCount(fetch, controller.signal).then(report, () => {
    if (!controller.signal.aborted) report(MISSING);
  });
  return () => controller.abort();
}

export default function AboutPage(_props: PageProps) {
  const [count, setCount] = useState(MISSING);
  useEffect(() => watchCount((url, init) => globalThis.fetch(url, init), setCount), []);
  const Icon = iconFor("globe");
  return (
    <section className="flex flex-col gap-2 p-card">
      <h1 className="flex items-center gap-2 font-display text-2xl tracking-wide">
        <Icon aria-hidden="true" className="size-5 shrink-0" />
        {count}
      </h1>
    </section>
  );
}
