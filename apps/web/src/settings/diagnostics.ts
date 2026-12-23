// Settings → Instance → Diagnostics (M9-09): the bundle an administrator
// reads before sharing it, from GET /api/_tansu/diagnostics.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** What is on the page: nothing yet, a request on its way, the bundle's text, or its failure. */
export type DiagnosticsState =
  { phase: "idle" } | { phase: "loading" } | { phase: "failed" } | { phase: "ready"; text: string; fileName: string };

/** Asks for the bundle and lays it out as the file will hold it. */
export async function loadDiagnostics(fetch: Fetch): Promise<DiagnosticsState> {
  try {
    const response = await fetch("/api/_tansu/diagnostics", {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return { phase: "failed" };
    const bundle = (await response.json()) as { createdAt?: unknown };
    const day = typeof bundle.createdAt === "string" ? bundle.createdAt.slice(0, 10) : "";
    return {
      phase: "ready",
      text: `${JSON.stringify(bundle, null, 2)}\n`,
      fileName: `tansu-diagnostics${/^\d{4}-\d{2}-\d{2}$/.test(day) ? `-${day}` : ""}.json`,
    };
  } catch {
    return { phase: "failed" };
  }
}

/** The button: the page says it is waiting, then shows what came. */
export async function showDiagnostics(fetch: Fetch, show: (state: DiagnosticsState) => void): Promise<void> {
  show({ phase: "loading" });
  show(await loadDiagnostics(fetch));
}

/** A link that saves exactly the text on the page, with no second request. */
export const diagnosticsHref = (text: string) => `data:application/json;charset=utf-8,${encodeURIComponent(text)}`;
