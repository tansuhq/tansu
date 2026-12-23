import { addMonths, IsoDateSchema, MonthSchema, monthsBetween, roundMinor } from "@tansuhq/contracts";
import { amountText, type HostApi, nameKey, ToolRefusedError } from "@tansuhq/sdk";
import { and, asc, desc, eq, gte, lte } from "drizzle-orm";
import { z } from "zod";
import type { CategoryStore } from "./categories.ts";
import { monthlySeries } from "./contracts.ts";
import { lastMonth, thisMonth } from "./last-year.ts";
import { pareto } from "./pareto.ts";
import { categories, transactions } from "./schema.ts";

// What an AI assistant can ask (docs/plugin-api.md, MCP tools). The figures
// come from the functions behind the pages, so the two never disagree.

type Api = Pick<HostApi, "db" | "clock" | "instance" | "mcpTool">;

const YEAR = 12;
const MAX_MONTHS = 600;
const MAX_ROWS = 500;
const TOP_MERCHANTS = 25;

const DateOrMonth = z.union([IsoDateSchema, MonthSchema]);
const rate = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 10_000) / 10_000 : null);

export function expenseTools(api: Api, store: CategoryStore): void {
  const { db, clock } = api;
  // Read on each call: setup may store another currency after this runs.
  const money = (minor: number) => amountText(minor, api.instance.currencyExponent);
  const moneyOrNull = (minor: number | null) => (minor === null ? null : money(minor));

  api.mcpTool({
    name: "query",
    description:
      "Finds the household's expenses and adds them up, by category (the default), merchant, month or year; group_by none lists the transactions, newest first. Amounts are in the currency given, net of refunds, which are negative. total covers everything that matched, also when omitted says that rows or groups were left out. Without dates it covers all the history, the current month included.",
    input: z.strictObject({
      from: DateOrMonth.optional().describe("First day or month, YYYY-MM-DD or YYYY-MM"),
      to: DateOrMonth.optional().describe("Last day or month, included"),
      category: z.string().trim().min(1).optional().describe("Part of a category's name, any case"),
      merchant: z.string().trim().min(1).optional().describe("Part of a merchant's name, any case"),
      description: z.string().trim().min(1).optional().describe("Part of a transaction's description, any case"),
      min_amount: z.number().optional().describe("Smallest amount of one transaction, 12.5 for 12.50"),
      max_amount: z.number().optional().describe("Largest amount of one transaction"),
      group_by: z.enum(["category", "merchant", "month", "year", "none"]).default("category"),
      limit: z.int().min(1).max(MAX_ROWS).default(50).describe("Most rows or groups to answer"),
    }),
    async run({ from, to, category, merchant, description, min_amount, max_amount, group_by, limit }) {
      const listed = await store.list();
      const asked = category === undefined ? null : nameKey(category);
      const chosen = listed.filter(({ name }) => asked === null || nameKey(name).includes(asked));
      if (asked !== null && chosen.length === 0)
        throw new ToolRefusedError(
          `no category has "${category}" in its name: ${listed.map((c) => c.name).join(", ")}`,
        );
      const scale = 10 ** api.instance.currencyExponent;
      const has = (text: string | null, part: string | undefined) =>
        part === undefined || (text !== null && nameKey(text).includes(nameKey(part)));

      const ids = new Map(chosen.map(({ id, name }) => [id, name]));
      const rows = (
        await db
          .select({
            date: transactions.date,
            precision: transactions.precision,
            amount: transactions.amount,
            categoryId: transactions.categoryId,
            merchant: transactions.merchant,
            description: transactions.description,
          })
          .from(transactions)
          .where(
            and(
              from === undefined ? undefined : gte(transactions.date, from.length === 7 ? `${from}-01` : from),
              to === undefined ? undefined : lte(transactions.date, to.length === 7 ? `${to}-31` : to),
              min_amount === undefined ? undefined : gte(transactions.amount, roundMinor(min_amount * scale)),
              max_amount === undefined ? undefined : lte(transactions.amount, roundMinor(max_amount * scale)),
            ),
          )
          .orderBy(desc(transactions.date), desc(transactions.id))
      ).filter((row) => ids.has(row.categoryId) && has(row.merchant, merchant) && has(row.description, description));

      const total = rows.reduce((sum, { amount }) => sum + amount, 0);
      const head = {
        currency: api.instance.baseCurrency,
        ...(asked === null ? {} : { categories: [...ids.values()] }),
        transactions: rows.length,
        total: money(total),
      };
      if (group_by === "none")
        return {
          ...head,
          rows: rows.slice(0, limit).map(({ date, precision, amount, categoryId, ...row }) => ({
            date: precision === "month" ? date.slice(0, 7) : date,
            amount: money(amount),
            category: ids.get(categoryId),
            ...row,
          })),
          omitted: Math.max(0, rows.length - limit),
        };

      const groups = new Map<string, { name: string | null; amount: number; transactions: number }>();
      for (const { date, categoryId, merchant: payee, amount } of rows) {
        const name = {
          category: ids.get(categoryId) ?? null,
          merchant: payee,
          month: date.slice(0, 7),
          year: date.slice(0, 4),
        }[group_by];
        // Spellings that differ only in case are one, as on the page.
        const key = name === null ? "" : nameKey(name);
        const group = groups.get(key) ?? { name, amount: 0, transactions: 0 };
        group.amount += amount;
        group.transactions += 1;
        groups.set(key, group);
      }
      const byTime = group_by === "month" || group_by === "year";
      const sorted = [...groups.values()].sort((a, b) =>
        byTime ? ((b.name ?? "") < (a.name ?? "") ? -1 : 1) : b.amount - a.amount,
      );
      return {
        ...head,
        groups: sorted.slice(0, limit).map(({ name, amount, transactions: count }) => ({
          [group_by]: name,
          amount: money(amount),
          transactions: count,
        })),
        omitted: Math.max(0, sorted.length - limit),
      };
    },
  });

  api.mcpTool({
    name: "structure",
    description:
      "What the household's spending is made of over a range of months, by default the last twelve with the current one: the total and its monthly average, the part in fixed categories (such as rent) and the flexible rest, each category's and the largest merchants' amount and share, from 0 to 1. A category or merchant whose refunds exceed its spending is left out of the shares.",
    input: z.strictObject({
      from: MonthSchema.optional().describe("First month, YYYY-MM"),
      to: MonthSchema.optional().describe("Last month, included"),
    }),
    async run(input) {
      const to = input.to ?? clock.month();
      const range = { from: input.from ?? addMonths(to, 1 - YEAR), to };
      if (range.from > to) throw new ToolRefusedError("from is after to");
      if (monthsBetween(range.from, to) >= MAX_MONTHS) throw new ToolRefusedError(`at most ${MAX_MONTHS} months`);
      await store.ready();
      const [months, byCategory, byMerchant] = await Promise.all([
        monthlySeries(api, range),
        pareto(api, { by: "category", range, limit: MAX_ROWS }),
        pareto(api, { by: "merchant", range, limit: TOP_MERCHANTS }),
      ]);
      const withData = months.filter((month) => month.byCategory.length > 0);
      const sum = (field: "total" | "fixed") => withData.reduce((total, month) => total + month[field], 0);
      const [total, fixed] = [sum("total"), sum("fixed")];
      const shares = ({ rows }: typeof byCategory) =>
        rows.map(({ label, amount, share }) => ({ name: label, amount: money(amount), share: rate(share, 1) }));
      return {
        currency: api.instance.baseCurrency,
        ...range,
        monthsWithExpenses: withData.length,
        total: money(total),
        monthlyAverage: withData.length > 0 ? money(roundMinor(total / withData.length)) : null,
        fixed: { amount: money(fixed), share: rate(fixed, total) },
        flexible: { amount: money(total - fixed), share: rate(total - fixed, total) },
        categories: shares(byCategory),
        topMerchants: shares(byMerchant),
      };
    },
  });

  api.mcpTool({
    name: "current_month",
    description:
      "The month in progress: what was spent up to today against the same days a year before, what the month has by category, transactions dated later in it included, and its transactions, newest first. Also the last complete month against the same month a year before. null means that nothing was recorded.",
    input: z.strictObject({}),
    async run() {
      await store.ready();
      const month = clock.month();
      const [soFar, last, [recorded], rows] = await Promise.all([
        thisMonth(api),
        lastMonth(api),
        monthlySeries(api, { from: month, to: month }),
        db
          .select({
            date: transactions.date,
            precision: transactions.precision,
            amount: transactions.amount,
            category: categories.name,
            merchant: transactions.merchant,
            description: transactions.description,
          })
          .from(transactions)
          .innerJoin(categories, eq(categories.id, transactions.categoryId))
          .where(and(gte(transactions.date, `${month}-01`), lte(transactions.date, `${month}-31`)))
          .orderBy(desc(transactions.date), asc(transactions.id)),
      ]);
      const names = new Map((await store.list()).map(({ id, name }) => [String(id), name]));
      const { total = 0, fixed = 0, byCategory = [] } = recorded ?? {};
      return {
        currency: api.instance.baseCurrency,
        month,
        today: clock.today(),
        spentSoFar: moneyOrNull(soFar.value),
        sameDaysLastYear: moneyOrNull(soFar.previous),
        wholeMonth: {
          total: money(total),
          fixed: money(fixed),
          flexible: money(total - fixed),
          categories: byCategory
            .toSorted((a, b) => b.amount - a.amount)
            .map(({ categoryId, amount }) => ({ name: names.get(categoryId), amount: money(amount) })),
        },
        transactions: rows.slice(0, MAX_ROWS).map(({ precision, date, amount, ...row }) => ({
          date: precision === "month" ? date.slice(0, 7) : date,
          amount: money(amount),
          ...row,
        })),
        omitted: Math.max(0, rows.length - MAX_ROWS),
        lastCompleteMonth: {
          month: addMonths(month, -1),
          total: moneyOrNull(last.value),
          yearBefore: moneyOrNull(last.previous),
        },
      };
    },
  });
}
