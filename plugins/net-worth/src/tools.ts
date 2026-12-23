import {
  addMonths,
  type Liabilities,
  type Month,
  type MonthlyExpenses,
  type MonthlyIncome,
  type MonthRange,
  MonthSchema,
  type MultiClient,
  monthsBetween,
  type SingleClient,
} from "@tansuhq/contracts";
import { amountText, type HostApi, ToolRefusedError } from "@tansuhq/sdk";
import { z } from "zod";
import { holdings, liquidNow } from "./charts.ts";
import { netWorth } from "./net-worth.ts";

// What an AI assistant can ask (docs/plugin-api.md, MCP tools): where the
// household stands and how it got there. The parts that other plugins know
// are left out, by name, when nobody provides them.

type Api = Pick<HostApi, "clock" | "contracts" | "instance" | "mcpTool">;

const YEAR = 12;
const MAX_MONTHS = 600;
const METRICS = ["net_worth", "assets_by_class", "debts", "income", "expenses", "savings"] as const;

const ratio = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 10_000) / 10_000 : null);

export function netWorthTools(api: Api): void {
  const { clock } = api;
  const money = (minor: number) => amountText(minor, api.instance.currencyExponent);
  const moneyOrNull = (minor: number | null | undefined) => (minor == null ? null : money(minor));

  const income = () => api.contracts.get("monthly-income@1") as SingleClient<MonthlyIncome> | null;
  const expenses = () => api.contracts.get("monthly-expenses@1") as SingleClient<MonthlyExpenses> | null;
  const debts = () => api.contracts.get("liabilities@1") as MultiClient<Liabilities> | null;

  /** What each month brought in and cost; null for a month nobody recorded, or without the plugin that knows. */
  const cashFlow = async (range: MonthRange) => {
    const [received, spent] = await Promise.all([income()?.series(range), expenses()?.series(range)]);
    const known = (rows: { month: Month; status: string; total: number }[] | undefined) =>
      new Map((rows ?? []).flatMap(({ month, status, total }) => (status === "none" ? [] : [[month, total]])));
    const [incoming, outgoing] = [known(received), known(spent)];
    return (received ?? spent ?? []).map(({ month, status }) => {
      const [inflow, outflow] = [incoming.get(month) ?? null, outgoing.get(month) ?? null];
      const saved = inflow === null || outflow === null ? null : inflow - outflow;
      // The current month has the same status in both.
      return { month, partial: status === "partial", income: inflow, expenses: outflow, saved };
    });
  };

  api.mcpTool({
    name: "overview",
    description:
      "Start here: where the household stands this month. Net worth against a month and a year before, assets by class, every account worth something, what is still owed, what can be spent or sold within a month (liquid), and income, expenses and savings over the last twelve complete months, counting only the months that have both. notAvailable names what no installed plugin knows. Amounts are in the currency given.",
    input: z.strictObject({}),
    async run() {
      const now = clock.month();
      const at = async (month: Month) => (await netWorth(api, { from: month, to: month }))[0];
      const [current, monthBefore, yearBefore, liquid, accounts, owed, flow] = await Promise.all([
        at(now),
        at(addMonths(now, -1)),
        at(addMonths(now, -YEAR)),
        liquidNow(api),
        holdings(api),
        debts()?.list({ from: now, to: now }),
        cashFlow({ from: addMonths(now, -YEAR), to: addMonths(now, -1) }),
      ]);
      const whole = flow.filter(({ saved }) => saved !== null);
      const sum = (field: "income" | "expenses" | "saved") =>
        whole.reduce((total, month) => total + (month[field] ?? 0), 0);
      return {
        currency: api.instance.baseCurrency,
        month: now,
        netWorth: {
          now: moneyOrNull(current?.netWorth),
          monthBefore: moneyOrNull(monthBefore?.netWorth),
          yearBefore: moneyOrNull(yearBefore?.netWorth),
        },
        assets: moneyOrNull(current?.assets),
        assetsByClass: (current?.byClass ?? []).map((split) => ({
          class: split.class,
          amount: money(split.amount),
          share: ratio(split.amount, current?.assets ?? 0),
        })),
        liquid: moneyOrNull(liquid.value),
        accounts: accounts.map(({ name, class: assetClass, plugin, balance, costBasis }) => ({
          ...{ name, class: assetClass, plugin, balance: money(balance) },
          ...(costBasis === null ? {} : { paidIn: money(costBasis) }),
        })),
        debts: moneyOrNull(current?.liabilities),
        debtList: (owed ?? []).flatMap(({ result }) =>
          result.flatMap(({ name, kind, schedule: [month] }) =>
            month ? [{ name, kind, owed: money(month.balance), paidThisMonth: money(month.payment) }] : [],
          ),
        ),
        lastTwelveMonths:
          whole.length === 0
            ? null
            : {
                months: whole.length,
                income: money(sum("income")),
                expenses: money(sum("expenses")),
                saved: money(sum("saved")),
                savingRate: ratio(sum("saved"), sum("income")),
              },
        notAvailable: [
          ...(income() ? [] : ["income"]),
          ...(expenses() ? [] : ["expenses"]),
          ...(debts() ? [] : ["debts"]),
        ],
      };
    },
  });

  api.mcpTool({
    name: "series",
    description:
      "One monthly series, by default the last twelve months with the current one. net_worth: assets, debts and what is left; assets_by_class: each class's value; debts: owed and paid, months after the current one projected from the loans' terms when to is in the future; income; expenses; savings: income minus expenses, and as a share of income. partial marks a month that is not over; a month nobody recorded is null or missing. Amounts are in the currency given.",
    input: z.strictObject({
      metric: z.enum(METRICS),
      from: MonthSchema.optional().describe("First month, YYYY-MM"),
      to: MonthSchema.optional().describe("Last month, included"),
    }),
    async run({ metric, ...input }) {
      const now = clock.month();
      const to = input.to && (metric === "debts" || input.to < now) ? input.to : now;
      const range = { from: input.from ?? addMonths(to, 1 - YEAR), to };
      if (range.from > to) throw new ToolRefusedError("from is after to, or after the current month");
      if (monthsBetween(range.from, to) >= MAX_MONTHS) throw new ToolRefusedError(`at most ${MAX_MONTHS} months`);
      const needs = { income: [income], expenses: [expenses], savings: [income, expenses], debts: [debts] }[
        metric as string
      ];
      if (needs?.some((client) => client() === null))
        throw new ToolRefusedError(`no installed plugin knows the household's ${metric}`);

      const rows = await {
        net_worth: async () =>
          (await netWorth(api, range)).map(({ month, assets, liabilities, netWorth: left }) => ({
            ...{ month, partial: month === now },
            ...{ netWorth: money(left), assets: money(assets), debts: money(liabilities) },
          })),
        assets_by_class: async () =>
          (await netWorth(api, range)).map(({ month, byClass }) => ({
            ...{ month, partial: month === now },
            ...Object.fromEntries(byClass.map((split) => [split.class, money(split.amount)])),
          })),
        debts: async () => {
          const months = new Map<Month, { owed: number; paid: number; projected: boolean }>();
          const lists = (await debts()?.list(range)) ?? [];
          for (const month of lists.flatMap(({ result }) => result).flatMap(({ schedule }) => schedule)) {
            const row = months.get(month.month) ?? { owed: 0, paid: 0, projected: month.projected };
            row.owed += month.balance;
            row.paid += month.payment;
            months.set(month.month, row);
          }
          return [...months]
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([month, { owed, paid, projected }]) => ({ month, owed: money(owed), paid: money(paid), projected }));
        },
        income: async () =>
          (await cashFlow(range)).map(({ month, partial, income: value }) => ({
            ...{ month, partial, income: moneyOrNull(value) },
          })),
        expenses: async () =>
          (await cashFlow(range)).map(({ month, partial, expenses: value }) => ({
            ...{ month, partial, expenses: moneyOrNull(value) },
          })),
        savings: async () =>
          (await cashFlow(range)).map(({ month, partial, saved, ...flow }) => ({
            ...{ month, partial, income: moneyOrNull(flow.income), expenses: moneyOrNull(flow.expenses) },
            ...{ saved: moneyOrNull(saved), savingRate: saved === null ? null : ratio(saved, flow.income ?? 0) },
          })),
      }[metric]();
      return { currency: api.instance.baseCurrency, metric, ...range, months: rows };
    },
  });
}
