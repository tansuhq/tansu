import { getTableConfig, integer, text } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";
import { tablePrefix, tables } from "../src/tables.ts";

describe("tables", () => {
  it("prefixes table names with the plugin id, hyphens as underscores", () => {
    const t = tables("savings-goals");
    const goals = t("goals", { id: integer().primaryKey(), name: text().notNull() });
    expect(getTableConfig(goals).name).toBe("savings_goals_goals");
    expect(getTableConfig(tables("yahoo-prices")("quotes", { id: integer() })).name).toBe("yahoo_prices_quotes");
    expect(tablePrefix("expenses")).toBe("expenses");
  });

  it("refuses an invalid or reserved plugin id, and a name that is not snake_case", () => {
    expect(() => tables("Savings")).toThrow();
    expect(() => tables("core")).toThrow();
    const t = tables("savings-goals");
    expect(() => t("Goals", { id: integer() })).toThrow(/snake_case/);
    expect(() => t("goal-list", { id: integer() })).toThrow(/snake_case/);
  });
});
