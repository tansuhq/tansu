import { definePlugin } from "@tansuhq/sdk";
import { provideCapitalGains } from "./capital-gains.ts";
import { provideIncomeTax } from "./income-tax.ts";
import { providePensionFund } from "./pension-fund.ts";
import { provideStatePension } from "./state-pension.ts";

// The Italian country pack (ADR 0012, ADR 0013): the rules other plugins
// simulate with, and nothing they own. It keeps no tables; the settings are
// one person's. The laws behind each figure are in docs/rules.md.
export default definePlugin({
  setup(api) {
    provideIncomeTax(api);
    provideCapitalGains(api);
    provideStatePension(api);
    providePensionFund(api);
    api.on("config.changed", () => {
      for (const contractId of ["income-tax@1", "state-pension-estimate@1"])
        api.emit("contract.changed", { contractId });
    });
  },
});
