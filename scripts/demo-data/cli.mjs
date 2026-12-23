#!/usr/bin/env node
// Writes the synthetic household as JSON:
//   node scripts/demo-data/cli.mjs [--today YYYY-MM-DD] [--months 36] [--seed tansu] [--out file.json]
// With --plugin expenses, income, debts, investments or net-worth it writes the file that plugin's import takes:
// upload it in Settings → Backups to fill a scratch instance.
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { household } from "./household.mjs";
import { PLUGIN_EXPORTS } from "./plugin-exports.mjs";

try {
  const { values } = parseArgs({
    options: {
      today: { type: "string", default: new Date().toISOString().slice(0, 10) },
      months: { type: "string", default: "36" },
      seed: { type: "string", default: "tansu" },
      out: { type: "string" },
      plugin: { type: "string" },
    },
  });
  const { today, seed, out, plugin } = values;
  if (plugin !== undefined && !Object.hasOwn(PLUGIN_EXPORTS, plugin))
    throw new Error(`--plugin is one of ${Object.keys(PLUGIN_EXPORTS).join(", ")}, not ${plugin}`);
  const data = household({ today, seed, months: Number(values.months) });
  const json = `${JSON.stringify(plugin ? PLUGIN_EXPORTS[plugin](data) : data, null, 2)}\n`;
  if (out) {
    writeFileSync(out, json);
    console.log(
      `${out}: ${data.expenses.length} expenses, ${data.income.length} income entries, ${data.balances.length} balances, ${data.loans.length} loans, ${data.trades.length} trades`,
    );
  } else process.stdout.write(json);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
