import { addMonths, type LiabilityMonth, type Money } from "@tansuhq/contracts";
import type { Terms } from "./terms.ts";

// Equal monthly instalments, each one the interest on what was left plus a
// part of it. Every amount is a whole number of minor units (ADR 0019).

export type Entry = Omit<LiabilityMonth, "projected">;

const MONTHS_A_YEAR = 12;

/** A month's interest on `balance`. */
export const interestOn = (balance: Money, rate: number): Money => Math.round((balance * rate) / MONTHS_A_YEAR);

/** The equal instalment that repays `balance` in `count` months. */
export function instalment(balance: Money, rate: number, count: number): Money {
  const monthly = rate / MONTHS_A_YEAR;
  if (monthly === 0) return Math.round(balance / count);
  // balance · r / (1 − (1 + r)^−count), in a form that keeps a tiny r's digits.
  return Math.round((balance * monthly) / -Math.expm1(-count * Math.log1p(monthly)));
}

/**
 * What one instalment of `amount` does to `balance`. The last one takes all
 * that is left, and so absorbs what the rounding of the others added up to.
 */
export function pay(balance: Money, rate: number, amount: Money, last: boolean): Omit<Entry, "month"> {
  const interest = interestOn(balance, rate);
  const repaid = last ? balance : Math.min(balance, Math.max(0, amount - interest));
  return { balance: balance - repaid, payment: interest + repaid, interest };
}

/** A loan from the month the money came to the one that repays the last of it. */
export function amortize({ principal, rate, instalments, firstMonth }: Terms): Entry[] {
  const amount = instalment(principal, rate, instalments);
  const months: Entry[] = [{ month: addMonths(firstMonth, -1), balance: principal, payment: 0, interest: 0 }];
  for (let i = 0, left = principal; i < instalments && left > 0; i++) {
    const paid = pay(left, rate, amount, i === instalments - 1);
    months.push({ month: addMonths(firstMonth, i), ...paid });
    left = paid.balance;
  }
  return months;
}
