import { addMonths, type Month } from "@tansuhq/contracts";

// An invented household for the predecessor's engine and this one: round
// numbers, in minor units, that belong to nobody.

export const LAST = "2029-12";
const months = Array.from({ length: 36 }, (_, i) => addMonths(LAST, i - 35));
/** Spending with seasons and one odd month, a loan of 300.00 inside it. */
export const SPENDING = months.map((month, i) => ({
  month,
  total: 180_000 + (i % 12) * 2_500 + (i === 30 ? 150_000 : 0),
  fixed: 90_000 + (i % 6) * 1_000,
}));
export const LOAN = { payment: 30_000, ends: "2034-06" as Month };
export const INCOME = months.map((month, i) => ({ month, total: 300_000 + (i % 12 === 11 ? 280_000 : 0) }));
export const INVESTABLE = months.map((month, i) => ({ month, value: 14_000_000 + i * 200_000 }));
export const POOLS = {
  investments: 15_000_000,
  cost: 11_000_000,
  cash: 2_000_000,
  fund: 4_000_000,
  fundPaidIn: 3_400_000,
};
export const RATES = { expenseGrowth: 0.02, investmentReturn: 0.05, fundReturn: 0.03, withdrawalRate: 0.04 };
export const SAVINGS = 100_000;
export const FUND_CONTRIBUTION = 20_000;
export const GROSS_SALARY = 4_000_000;
export const FUND_SINCE: Month = "2012-03";
export const WORK_ENDS: Month = "2036-08";
export const PENSION = [
  { from: "2048-02" as Month, monthly: 110_000 },
  { from: "2051-02" as Month, monthly: 150_000 },
];
export const END: Month = "2075-12";

/** What each scenario changes. */
export const SCENARIOS = {
  earlyIncome: { earlyIncome: true, redemption: false, investments: POOLS.investments },
  fromRetirement: { earlyIncome: false, redemption: false, investments: POOLS.investments },
  redemption: { earlyIncome: true, redemption: true, investments: POOLS.investments },
  depletion: { earlyIncome: false, redemption: true, investments: 5_000_000 },
} as const;
/** The months a snapshot keeps: every eighteenth. */
export const sampled = (month: Month): boolean => {
  for (let at: Month = LAST; at <= month; at = addMonths(at, 18)) if (at === month) return true;
  return false;
};
