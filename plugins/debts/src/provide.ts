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
 * Provides `liabilities@1`, whose ids are the table's as strings. When a
 * debt has several balances on record for one month, the one entered by hand
 * counts, otherwise the one added last.
 */
export function provideLiabilities(api: Pick<HostApi, "db" | "clock" | "provide">, { list }: LiabilityStore): void {
  const implementation: ContractImplementation<Liabilities> = {
    async list({ from, to }) {
      const now = api.clock.month();
      const rows = await api.db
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
      return (await list()).flatMap(({ id, name, kind, ...row }) => {
        // The table's own checks hold: these terms are whole or absent.
        const terms = readTerms(row) as Terms | null;
        const schedule = scheduleOf(terms, recorded.get(id) ?? new Map(), now).filter(
          ({ month }) => month >= from && month <= to,
        );
        return schedule.length > 0 ? [{ id: String(id), name, kind, schedule }] : [];
      });
    },
  };
  api.provide("liabilities@1", implementation);
}
