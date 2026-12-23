import type { ContractImplementation, Liabilities, Month } from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";
import { asc, desc, isNotNull } from "drizzle-orm";
import type { LiabilityStore } from "./liabilities.ts";
import { type Recorded, scheduleOf } from "./schedule.ts";
import { balances } from "./schema.ts";
import { readTerms, type Terms } from "./terms.ts";

/** Announces a write to the contract's consumers; without `months`, every month may have changed. */
export const announceChanges = (api: Pick<HostApi, "emit">) => (months?: string[]) =>
  api.emit("contract.changed", { contractId: "liabilities@1", ...(months ? { months } : {}) });

/**
 * Every debt with its whole schedule, in creation order; one with neither
 * terms nor a month on record has an empty one. When a debt has several
 * balances on record for one month, the one entered by hand counts,
 * otherwise the one added last.
 */
export async function schedules({ db, clock }: Pick<HostApi, "db" | "clock">, { list }: LiabilityStore) {
  const now = clock.month();
  const rows = await db
    .select()
    .from(balances)
    // The one that counts comes last, and replaces the others in the map.
    .orderBy(desc(isNotNull(balances.connector)), asc(balances.id));
  const recorded = new Map<number, Map<Month, Recorded>>();
  for (const { liabilityId, month, balance, payment, interest } of rows) {
    const months = recorded.get(liabilityId) ?? new Map<Month, Recorded>();
    recorded.set(liabilityId, months);
    months.set(month, { balance, payment, interest });
  }
  return (await list()).map((liability) => {
    // The table's own checks hold: these terms are whole or absent.
    const terms = readTerms(liability) as Terms | null;
    return { liability, schedule: scheduleOf(terms, recorded.get(liability.id) ?? new Map(), now) };
  });
}

/** Provides `liabilities@1`, whose ids are the table's as strings. */
export function provideLiabilities(api: Pick<HostApi, "db" | "clock" | "provide">, store: LiabilityStore): void {
  const implementation: ContractImplementation<Liabilities> = {
    async list({ from, to }) {
      return (await schedules(api, store)).flatMap(({ liability: { id, name, kind }, schedule }) => {
        const months = schedule.filter(({ month }) => month >= from && month <= to);
        return months.length > 0 ? [{ id: String(id), name, kind, schedule: months }] : [];
      });
    },
  };
  api.provide("liabilities@1", implementation);
}
