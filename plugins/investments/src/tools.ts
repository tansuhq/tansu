import { amountText, type HostApi, ToolRefusedError } from "@tansuhq/sdk";
import { z } from "zod";
import { monthEnds } from "./charts.ts";
import { heldNow, readHoldings } from "./holdings.ts";
import { before, drawdowns, portfolio } from "./performance.ts";

// What an AI assistant can ask (docs/plugin-api.md, MCP tools): the overview
// page's figures, for the whole portfolio or one instrument.

const YEAR = 365.25 * 24 * 60 * 60 * 1000;
const NOTES: Record<string, string> = {
  oversold: "more units were sold than bought: a purchase is missing",
  currency: "the price source quotes another currency: valued at the last price known in this one",
  unavailable: "the price source failed: valued at the last price known",
  noPrice: "no price is known: valued at zero",
};

const rate = (value: number) => Math.round(value * 10_000) / 10_000;

export function investmentTools(
  api: Pick<HostApi, "db" | "clock" | "contracts" | "instance" | "logger" | "mcpTool">,
): void {
  const money = (minor: number) => amountText(minor, api.instance.currencyExponent);

  api.mcpTool({
    name: "portfolio",
    description:
      "What the household holds on the market today and how it did: each instrument's units, latest price, value, cost and gain, and for the whole the value, the gain since the start (dividends and sales included, minus fees), the time-weighted return, which money put in or taken out does not move, and the drawdowns, how far below its highest it is. Rates are fractions: 0.05 is 5%. No tax is counted. Amounts are in the currency given; a holding's note says when its value is in doubt.",
    input: z.strictObject({
      instrument: z.string().trim().min(1).optional().describe("Only this one: its symbol, or part of its name"),
      by_month: z.boolean().default(false).describe("Also the value and the cost at each month's end"),
    }),
    async run({ instrument, by_month }) {
      const everything = await readHoldings(api, api.clock.today());
      const asked = instrument?.toLowerCase();
      const symbol = everything.filter((held) => held.instrument.symbol.toLowerCase() === asked);
      const named = everything.filter((held) => held.instrument.name.toLowerCase().includes(asked ?? ""));
      const chosen = symbol.length > 0 ? symbol : named;
      if (asked !== undefined && chosen.length === 0)
        throw new ToolRefusedError(
          `no instrument is "${instrument}": ${everything.map((held) => `${held.instrument.name} (${held.instrument.symbol})`).join(", ") || "none was ever traded"}`,
        );

      const days = portfolio(chosen);
      const last = days.at(-1);
      const now = api.clock.month();
      const drops = drawdowns(days);
      const [first] = days;
      const years = first && last ? (Date.parse(last.date) - Date.parse(first.date)) / YEAR : 0;
      return {
        currency: api.instance.baseCurrency,
        holdings: heldNow(chosen).map(
          ({ name, symbol: code, units, price, priceDate, value, cost, gain, ...held }) => ({
            ...{ name, symbol: code, units, price, priceDate },
            ...{ value: money(value), cost: money(cost), gain: money(gain) },
            gainRate: held.gainRate === null ? null : rate(held.gainRate),
            ...(held.note ? { note: NOTES[held.note] } : {}),
          }),
        ),
        performance: last
          ? {
              ...{ since: first?.date, asOf: last.date },
              ...{ value: money(last.value), cost: money(last.cost), gain: money(last.gain) },
              valueAtLastMonthEnd: money(before(days, now)?.value ?? 0),
              return: rate(last.index - 1),
              // Under a year, a yearly rate would blow a few weeks up.
              yearlyReturn: years >= 1 && last.index > 0 ? rate(last.index ** (1 / years) - 1) : null,
              drawdowns: drops && {
                now: { depth: rate(drops.now.depth), days: drops.now.days },
                deepest: rate(drops.worst.depth),
                longestDays: drops.worst.days,
                medianDepth: rate(drops.typical.depth),
              },
            }
          : null,
        ...(by_month
          ? {
              months: monthEnds(days, now).map(({ month, day }) => ({
                ...{ month, value: day && money(day.value), cost: day && money(day.cost) },
              })),
            }
          : {}),
      };
    },
  });
}
