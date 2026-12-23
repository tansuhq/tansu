// The synthetic household as the files the plugins' imports take back
// (docs/plugin-api.md, Export and import): Settings → Backups uploads one.

const file = (plugin, today, tables) => ({
  format: "tansu-plugin-export",
  version: 1,
  plugin,
  pluginVersion: "0.0.0-demo",
  exportedAt: `${today}T00:00:00.000Z`,
  tables: Object.entries(tables).map(([name, rows]) => ({ name, format: "csv", rows })),
});
// What the household could not stop paying, as a new install marks it.
const FIXED = ["Housing", "Utilities", "Taxes and insurance"];
// Without its id a row counts as entered by hand, so it can be edited.
const byHand = (rows) => rows.map(({ externalId: _id, ...row }) => row);

export const PLUGIN_EXPORTS = {
  expenses: ({ today, expenses }) =>
    file("expenses", today, {
      categories: [...new Set(expenses.map(({ category }) => category))].map((name) => ({
        name,
        fixed: FIXED.includes(name),
      })),
      transactions: byHand(expenses),
    }),
  income: ({ today, income }) =>
    file("income", today, {
      sources: [...new Map(income.map(({ source, kind }) => [source, { name: source, kind }])).values()],
      entries: byHand(income).map(({ kind: _kind, ...row }) => row),
    }),
  debts: ({ today, loans }) => file("debts", today, { liabilities: loans }),
  investments: ({ today, instruments, trades, prices }) =>
    file("investments", today, {
      instruments,
      transactions: byHand(trades).map(({ instrument, ...row }) => ({ ...row, ...instrument })),
      prices,
    }),
  "net-worth": ({ today, balances }) =>
    file("net-worth", today, {
      accounts: [
        ...new Map(
          balances.map((row) => [row.account, { name: row.account, class: row.class, liquid: row.liquid }]),
        ).values(),
      ],
      balances: byHand(balances).map(({ class: _class, liquid: _liquid, ...row }) => row),
    }),
};
