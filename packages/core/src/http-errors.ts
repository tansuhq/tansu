import type { Env, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

/** The one error shape every `/api` answer uses (docs/plugin-api.md, Routes). */
export const errorBody = (code: string, message: string) => ({ error: { code, message } });

/** The largest request body the API reads. A route that needs more is listed as an upload. */
export const API_BODY_LIMIT = 1024 * 1024;

/**
 * A route that takes a file as its raw body instead of JSON: the write guard
 * accepts its one content type, and the body limit is its own. A type other
 * than the three "simple" ones still needs a CORS preflight, so a cross-site
 * form cannot send it.
 */
export type Upload = { path: string; type: string; maxBytes: number };

/** What a log line may say about a thrown value: its name and code, never its message (rule 29). */
export function describeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { name: "Error" };
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" || typeof code === "number" ? { name: error.name, code } : { name: error.name };
}

/**
 * The first three segments of a path (`/api/p/<plugin id>`, `/api/_tansu/login`):
 * enough to find the failing plugin or route, too little to carry a record's data.
 */
export const scopeOf = (path: string): string => path.split("/").slice(0, 4).join("/");

/**
 * Gives an API app the documented error answers: a body limit (413), a 404
 * for an unknown path or method, and a 500 for a handler that throws, all as
 * `{ error: { code, message } }`. Call it before adding routes, so the body
 * limit runs first. A throw is logged as one JSON line with the method, its
 * scope (`scopeOf`: the rest of the path can carry data), and the error's
 * name and code.
 */
export function apiErrors<E extends Env>(
  app: Hono<E>,
  log?: (line: string) => void,
  uploads: readonly Upload[] = [],
): void {
  const limit = (maxSize: number, text: string) =>
    bodyLimit({ maxSize, onError: (c) => c.json(errorBody("payload_too_large", text), 413) });
  const fallback = limit(API_BODY_LIMIT, "request bodies are limited to 1 MiB");
  const raised = new Map(
    uploads.map((upload) => [
      upload.path,
      limit(upload.maxBytes, `this upload is limited to ${Math.floor(upload.maxBytes / 1024 / 1024)} MiB`),
    ]),
  );
  app.use((c, next) => (raised.get(c.req.path) ?? fallback)(c, next));
  app.notFound((c) => c.json(errorBody("not_found", "no such endpoint"), 404));
  app.onError((error, c) => {
    log?.(
      JSON.stringify({
        level: "error",
        message: "request failed",
        method: c.req.method,
        scope: scopeOf(c.req.path),
        error: describeError(error),
      }),
    );
    return c.json(errorBody("internal_error", "the server failed to answer"), 500);
  });
}
