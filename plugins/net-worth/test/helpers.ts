import type { AssetFixtureAccount } from "@tansuhq/contracts/conformance";
import { nameKey } from "@tansuhq/sdk";
import { createHarness, type Harness } from "@tansuhq/sdk/testing";
import plugin from "../src/index.ts";

export const editor = { id: 2, role: "editor" } as const;
export const viewer = { id: 3, role: "viewer" } as const;
export type Row = { id: number; version: number } & Record<string, unknown>;
export type Page = { rows: Row[]; nextCursor: string | null };

export const start = (more: Partial<Parameters<typeof createHarness>[0]> = {}) =>
  createHarness({ dir: new URL("..", import.meta.url).pathname, plugin, ...more });

/** Stores a suite's accounts and balances as if the user had typed them. */
export function seed(harness: Harness, accounts: readonly AssetFixtureAccount[]): void {
  for (const { name, class: assetClass, liquid, balances } of accounts) {
    harness.sql.all(
      "INSERT INTO net_worth_accounts (name, name_key, class, liquid) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
      name,
      nameKey(name),
      assetClass,
      Number(liquid),
    );
    for (const { month, balance, costBasis = null } of balances)
      harness.sql.all(
        `INSERT INTO net_worth_balances (account_id, month, balance, cost_basis)
         SELECT id, ?, ?, ? FROM net_worth_accounts WHERE name = ?`,
        month,
        balance,
        costBasis,
        name,
      );
  }
}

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
    ((await (await get(path, query)).json()) as Page).rows;
  return { get, send, rows };
};
