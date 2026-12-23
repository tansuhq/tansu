import { type CapitalGainsTax, type ContractImplementation, type GainCategory, roundMinor } from "@tansuhq/contracts";
import type { HostApi } from "@tansuhq/sdk";

/** D.L. 66/2014 art. 3: 26%, but 12.5% on Italian government bonds and those treated like them. */
const RATES: Record<GainCategory, number> = { equity: 0.26, fund: 0.26, "government-bond": 0.125, other: 0.26 };

/** Provides `capital-gains-tax@1`: one rate a category, whatever the year. */
export function provideCapitalGains(api: Pick<HostApi, "provide">): void {
  const implementation: ContractImplementation<CapitalGainsTax> = {
    tax: ({ gain, category }) => roundMinor(Math.max(0, gain) * RATES[category]),
  };
  api.provide("capital-gains-tax@1", implementation);
}
