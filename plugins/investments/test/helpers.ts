import { createHarness, type Harness } from "@tansuhq/sdk/testing";
import plugin from "../src/index.ts";

export const editor = { id: 2, role: "editor" } as const;
export const viewer = { id: 3, role: "viewer" } as const;
export type Row = { id: number; version: number } & Record<string, unknown>;

export const start = (more: Partial<Parameters<typeof createHarness>[0]> = {}) =>
  createHarness({ dir: new URL("..", import.meta.url).pathname, plugin, now: "2030-06-15T12:00:00Z", ...more });

/** The plugin's routes, as the shell calls them. */
export const caller = (harness: () => Harness) => {
  const get = (path: string, query: Record<string, string | number> = {}) =>
    harness().request(`${path}?${new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]))}`, {
      user: viewer,
    });
  const send = async (path: string, method: string, body: unknown, user: typeof editor | typeof viewer = editor) => {
    const response = await harness().request(path, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      user,
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const rows = async (path: string, query?: Record<string, string | number>) =>
    ((await (await get(path, query)).json()) as { rows: Row[] }).rows;
  return { get, send, rows };
};
