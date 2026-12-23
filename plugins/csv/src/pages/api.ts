import type { IngestResult, ReleaseResult } from "@tansuhq/contracts";
import type { MappedRow, Mapping } from "@tansuhq/sdk/tabular";
import type { Setup } from "../routes.ts";
import type { Source } from "../sources.ts";

// What the page asks the plugin: plain functions over a `fetch`, so that
// they are tested without a browser.

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export type Loaded = { setup: Setup; sources: Source[] };

/** A request the plugin refused, or that never arrived; `key` says why, in the page's words. */
export class Refused extends Error {
  readonly key: string;
  constructor(key: string) {
    super(key);
    this.key = key;
  }
}

async function ask<T>(fetch: Fetch, path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`/api/p/csv${path}`, {
    method,
    credentials: "same-origin",
    headers: { accept: "application/json", ...(body !== undefined && { "content-type": "application/json" }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  }).catch(() => null);
  if (!response) throw new Refused("csv:errors.offline");
  const answer = (await response.json().catch(() => null)) as { error?: { fields?: Record<string, string> } } | null;
  if (response.ok && answer) return answer as T;
  const known = Object.values(answer?.error?.fields ?? {})[0];
  throw new Refused(known ?? (response.status === 404 ? "csv:errors.gone" : "csv:errors.failed"));
}

export async function load(fetch: Fetch): Promise<Loaded> {
  const [setup, { rows }] = await Promise.all([
    ask<Setup>(fetch, "/setup"),
    ask<{ rows: Source[] }>(fetch, "/sources"),
  ]);
  return { setup, sources: rows };
}

export const undo = (fetch: Fetch, id: number) => ask<{ deleted: number }>(fetch, "/sources", "DELETE", { id });
export const release = (fetch: Fetch, id: number) => ask<ReleaseResult>(fetch, "/sources/release", "POST", { id });

const MAX_ROWS = 5000;
/** The server takes a request of 1 MiB; a character is up to three bytes of it. */
const MAX_CHARACTERS = 300_000;

/** The rows in requests the server accepts. */
export function batches(rows: readonly MappedRow[]): Record<string, unknown>[][] {
  const all: Record<string, unknown>[][] = [];
  let size = Number.POSITIVE_INFINITY;
  for (const { externalId, values } of rows) {
    const row = { ...values, externalId };
    const length = JSON.stringify(row).length + 1;
    if (size + length > MAX_CHARACTERS || all.at(-1)?.length === MAX_ROWS) {
      all.push([]);
      size = 0;
    }
    all.at(-1)?.push(row);
    size += length;
  }
  return all;
}

export type Written = Pick<IngestResult, "inserted" | "updated" | "unchanged"> & {
  /** Rows the plugin that keeps them refused: where they are in the file, and why. */
  rejected: { line: number; reason: string }[];
};
export type Job = {
  /** The import this file continues; without it, a new one called `name`. */
  id?: number;
  name: string;
  mapping: Mapping;
  fileName: string;
  rows: readonly MappedRow[];
};

/**
 * Saves the mapping, then sends the rows one batch at a time. One that fails
 * leaves the ones before it written: sending the file again recognises them.
 */
export async function importRows(fetch: Fetch, job: Job, progress: (sent: number) => void): Promise<Written> {
  const { rows, id: known, name, mapping, fileName } = job;
  const { id } = await ask<{ id: number }>(fetch, "/sources", "POST", { id: known, name, mapping, fileName });
  const lines = new Map(rows.map(({ externalId, line }) => [externalId, line]));
  const written: Written = { inserted: 0, updated: 0, unchanged: 0, rejected: [] };
  let sent = 0;
  for (const batch of batches(rows)) {
    const result = await ask<IngestResult>(fetch, "/sources/rows", "POST", { id, rows: batch });
    for (const count of ["inserted", "updated", "unchanged"] as const) written[count] += result[count];
    for (const { externalId, reason } of result.rejected)
      written.rejected.push({ line: lines.get(externalId) as number, reason });
    sent += batch.length;
    progress(sent);
  }
  return written;
}
