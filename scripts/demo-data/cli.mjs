#!/usr/bin/env node
// Writes the synthetic household as JSON:
//   node scripts/demo-data/cli.mjs [--today YYYY-MM-DD] [--months 36] [--seed tansu] [--out file.json]
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { household } from "./household.mjs";

try {
  const { values } = parseArgs({
    options: {
      today: { type: "string", default: new Date().toISOString().slice(0, 10) },
      months: { type: "string", default: "36" },
      seed: { type: "string", default: "tansu" },
      out: { type: "string" },
    },
  });
  const { today, seed, out } = values;
  const data = household({ today, seed, months: Number(values.months) });
  const json = `${JSON.stringify(data, null, 2)}\n`;
  if (out) {
    writeFileSync(out, json);
    console.log(`${out}: ${data.expenses.length} expenses, ${data.income.length} income entries`);
  } else process.stdout.write(json);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
