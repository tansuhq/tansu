import { iconFor, MISSING } from "@tansuhq/ui";
import { useEffect, useState } from "react";

// A custom page (ADR 0023): built by vite.config.ts in library mode with
// react and @tansuhq/ui external, so it runs on the shell's copies through
// the import map. It shows the greeting for `?name=`, fetched with hooks,
// which is all a toy needs to prove the shared React works.

export type PageProps = { plugin: string; params: Record<string, string> };

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** The greeting for `name`, or the UI kit's missing-value mark when it cannot be had. */
export async function loadGreeting(fetch: Fetch, name: string | undefined, signal?: AbortSignal): Promise<string> {
  const query = name ? `?name=${encodeURIComponent(name)}` : "";
  const response = await fetch(`/api/p/greeting-consumer/message${query}`, {
    credentials: "same-origin",
    headers: { accept: "application/json" },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) return MISSING;
  const body = (await response.json()) as { text?: unknown };
  return typeof body.text === "string" ? body.text : MISSING;
}

/** Loads the greeting into `report` and returns what cancels it, for an effect's cleanup. */
export function watchGreeting(fetch: Fetch, name: string | undefined, report: (text: string) => void): () => void {
  const controller = new AbortController();
  loadGreeting(fetch, name, controller.signal).then(report, () => {
    if (!controller.signal.aborted) report(MISSING);
  });
  return () => controller.abort();
}

export default function HelloPage({ params }: PageProps) {
  const [text, setText] = useState(MISSING);
  const name = params.name;
  useEffect(() => watchGreeting((url, init) => globalThis.fetch(url, init), name, setText), [name]);
  const Icon = iconFor("users");
  return (
    <section className="flex items-center gap-2">
      <Icon aria-hidden="true" className="size-5 shrink-0" />
      <h1 className="font-display text-2xl tracking-wide">{text}</h1>
    </section>
  );
}
