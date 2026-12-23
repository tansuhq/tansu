import { createHarness } from "@tansuhq/sdk/testing";
import { startDraft } from "@tansuhq/ui/mapping";
import plugin from "../src/index.ts";
import type { Fetch } from "../src/pages/api.ts";

const dir = new URL("..", import.meta.url).pathname;
type Row = Record<string, unknown> & { externalId: string };

/** A made-up plugin that keeps expenses: rows by source and external id. */
export function keeper() {
  const kept = new Map<string, Map<string, Row>>();
  return {
    kept,
    provider: {
      ingest({ source, mode, rows }: { source: string; mode: string; rows: Row[] }) {
        const mine = kept.get(source) ?? new Map<string, Row>();
        kept.set(source, mine);
        const result = { inserted: 0, updated: 0, unchanged: 0, deleted: 0, rejected: [] as object[] };
        if (mode === "snapshot") {
          result.deleted = mine.size;
          mine.clear();
        }
        for (const row of rows) {
          if (row.category === "Refused") result.rejected.push({ externalId: row.externalId, reason: "expenses:no" });
          else if (mine.has(row.externalId)) result.unchanged++;
          else {
            mine.set(row.externalId, row);
            result.inserted++;
          }
        }
        return result;
      },
      release({ source }: { source: string }) {
        const released = kept.get(source)?.size ?? 0;
        kept.delete(source);
        return { released, dropped: 0 };
      },
    },
  };
}

export async function start(providers: Record<string, ReturnType<typeof keeper>["provider"]>) {
  const harness = await createHarness({ dir, plugin, providers });
  /** The page's `fetch`, answered by the plugin's own routes. */
  const fetch: Fetch = (url, init) => harness.request(url.replace("/api/p/csv", ""), init ?? {});
  return { harness, fetch };
}

export const usual = { decimal: ".", dates: "mdy" } as const;
export const SETUP = { datasets: ["expenses" as const], numberLocale: "it-IT", currency: "EUR", currencyExponent: 2 };

/** An invented bank's export: a title, `;`, decimal commas, spending below zero. */
export const BANK = `Invented Bank
Data;Importo;Categoria;Negozio
03/01/2030;-12,50;Food;Corner shop
03/01/2030;-12,50;Food;Corner shop
04/01/2030;1.000,00;Salary;
05/01/2030;-7,00;Refused;`;
export const bytes = (text: string) => new TextEncoder().encode(text);
export const mapping = startDraft([["Date", "Amount", "Category"]], "expenses", usual);
