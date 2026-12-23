import { addMonths, type LiabilityMonth, type Money, type Month, monthsBetween } from "@tansuhq/contracts";
import type { Terms } from "./terms.ts";

// What is owed month by month. Every amount is a whole number of minor units
// (ADR 0019). An instalment is the interest on what was left plus a part of
// it.

type Entry = Omit<LiabilityMonth, "projected">;

const MONTHS_A_YEAR = 12;

/** A month's interest on `balance`. */
const interestOn = (balance: Money, rate: number): Money => Math.round((balance * rate) / MONTHS_A_YEAR);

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
function pay(balance: Money, rate: number, amount: Money, last: boolean): Omit<Entry, "month"> {
  const interest = interestOn(balance, rate);
  const repaid = last ? balance : Math.min(balance, Math.max(0, amount - interest));
  return { balance: balance - repaid, payment: interest + repaid, interest };
}

/** What is on record for a month, by hand or from a connector. */
export type Recorded = { balance: Money; payment: Money | null; interest: Money | null };

/** A recorded month after one that ended at `before`, with what nobody said worked out where the balances allow. */
function complete({ balance, payment, interest }: Recorded, before: Money, rate: number): Omit<Entry, "month"> {
  const repaid = before - balance;
  if (payment !== null)
    return { balance, payment, interest: interest ?? Math.min(payment, Math.max(0, payment - repaid)) };
  const due = interest ?? interestOn(before, rate);
  // A balance that rose more than its interest was not paid at all.
  const paid = Math.max(0, repaid + due);
  return { balance, payment: paid, interest: interest ?? Math.min(due, paid) };
}

/**
 * A debt from its first month to the one it is paid off in. A month on
 * record is as recorded. For the others:
 *
 * - the terms' instalments go on, each from the balance before it. After a
 *   recorded balance they are worked out again over the months left, so an
 *   early repayment lowers them and the last month stays the same;
 * - without terms, or past their last instalment, the balance stays as it
 *   was, up to `now`: nothing says what comes after.
 */
export function scheduleOf(terms: Terms | null, recorded: ReadonlyMap<Month, Recorded>, now: Month): LiabilityMonth[] {
  const start = terms && addMonths(terms.firstMonth, -1);
  const known = [...recorded.keys(), ...(start ? [start] : [])].sort();
  const [first, settled] = [known[0], known.at(-1)];
  if (!first || !settled) return [];
  const end = terms && addMonths(terms.firstMonth, terms.instalments - 1);

  const stop = [settled, now, ...(end ? [end] : [])].sort().at(-1) as Month;

  const months: LiabilityMonth[] = [];
  let left = 0;
  let amount: Money | null = null;
  for (let i = 0; i <= monthsBetween(first, stop); i++) {
    const month = addMonths(first, i);
    const repaying = terms !== null && month >= terms.firstMonth && month <= (end as Month);
    if (month > settled && (left === 0 || (!repaying && month > now))) break;
    const own = recorded.get(month);
    let entry: Omit<Entry, "month">;
    if (own) {
      const opening = month === first || month === start;
      entry = opening
        ? { balance: own.balance, payment: own.payment ?? 0, interest: own.interest ?? 0 }
        : complete(own, left, repaying ? terms.rate : 0);
      amount = null;
    } else if (terms && month === start) entry = { balance: terms.principal, payment: 0, interest: 0 };
    else if (repaying) {
      const count = monthsBetween(month, end as Month) + 1;
      amount ??= instalment(left, terms.rate, count);
      entry = pay(left, terms.rate, amount, count === 1);
    } else entry = { balance: left, payment: 0, interest: 0 };
    left = entry.balance;
    months.push({ month, ...entry, projected: month > now });
  }
  return months;
}
