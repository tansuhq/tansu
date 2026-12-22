// The synthetic household as the files the plugins' imports take back
// (docs/plugin-api.md, Export and import): Settings → Backups uploads one.

/** The expenses plugin's file. Its rows count as entered by hand, so they can be edited. */
export function expensesExport({ today, expenses }) {
  return {
    format: "tansu-plugin-export",
    version: 1,
    plugin: "expenses",
    pluginVersion: "0.0.0-demo",
    exportedAt: `${today}T00:00:00.000Z`,
    tables: [
      {
        name: "transactions",
        format: "csv",
        rows: expenses.map(({ externalId: _id, ...row }) => row),
      },
    ],
  };
}

export const PLUGIN_EXPORTS = { expenses: expensesExport };
