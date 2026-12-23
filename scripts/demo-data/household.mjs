// The synthetic household (M3-01, rule 9): the only data that may appear in
// screenshots, e2e runs and docs. Every name, merchant and amount below was
// invented for this file; none comes from a real person's records.
//
// Rows have the shape of `expenses.ingest@1`, `income.ingest@1`,
// `asset-balances.ingest@1` and `investments.ingest@1`
// (docs/contracts/v1.md); a loan is its terms, a price one of the day. A
// month depends only on the seed and on itself, so moving `today` forward
// adds rows and never changes the older ones.

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY = /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/;

/** Costs that come back every month (or in `months`), on a fixed day. */
const REGULAR = [
  { key: "rent", category: "Housing", merchant: "Larkspur Lettings", day: 1, amount: 88_000, yearly: 0.02 },
  { key: "building", category: "Housing", merchant: "Larkspur Lettings", day: 5, amount: 7_500, months: [1, 4, 7, 10] },
  { key: "power", category: "Utilities", merchant: "Brightwire Energy", day: 12, amount: 6_200, spread: 0.15 },
  {
    key: "heating",
    category: "Utilities",
    merchant: "Emberline Gas",
    day: 14,
    amount: 9_800,
    spread: 0.2,
    months: [1, 2, 3, 11, 12],
  },
  { key: "internet", category: "Utilities", merchant: "Fennel Fibre", day: 8, amount: 2_790 },
  { key: "phones", category: "Utilities", merchant: "Pebble Mobile", day: 18, amount: 1_980 },
  { key: "transit", category: "Transport", merchant: "Tramway Pass Office", day: 2, amount: 3_900 },
  { key: "gym", category: "Leisure and culture", merchant: "Copperleaf Gym", day: 3, amount: 3_400 },
  { key: "streaming", category: "Leisure and culture", merchant: "Moonreel", day: 21, amount: 1_199 },
  {
    key: "music-class",
    category: "Education and family",
    merchant: "Little Oboe School",
    day: 6,
    amount: 5_500,
    months: [1, 2, 3, 4, 5, 9, 10, 11, 12],
  },
  {
    key: "car-insurance",
    category: "Taxes and insurance",
    merchant: "Harbourlight Mutual",
    day: 16,
    amount: 41_000,
    months: [3],
  },
  // Known only by month, as many imported records are.
  {
    key: "waste-tax",
    category: "Taxes and insurance",
    merchant: null,
    amount: 13_600,
    months: [6, 12],
    description: "Waste collection tax",
  },
];

/** Costs that vary: `count` purchases a month, each within `amount`; `busy` months have twice as many. */
const VARIABLE = [
  {
    key: "groceries",
    category: "Groceries",
    merchants: ["Juniper Grocers", "The Turnip Cart", "Oat & Barley"],
    count: [8, 11],
    amount: [1_400, 7_800],
  },
  {
    key: "eating-out",
    category: "Restaurants and bars",
    merchants: ["Trattoria Zafferano Blu", "Night Kettle Bar", "Noodle Lantern"],
    count: [3, 6],
    amount: [900, 6_400],
    busy: [7, 12],
  },
  {
    key: "fuel",
    category: "Transport",
    merchants: ["Quillstone Fuel"],
    count: [1, 2],
    amount: [3_500, 6_000],
    busy: [8],
  },
  {
    key: "health",
    category: "Health",
    merchants: ["Sage Lane Pharmacy", "Dr Marigold Dental"],
    count: [0, 2],
    amount: [800, 9_000],
  },
  {
    key: "clothing",
    category: "Clothing and personal care",
    merchants: ["Thimble & Thread", "Velvet Comb"],
    count: [1, 2],
    amount: [1_800, 9_500],
    busy: [1, 7],
  },
  {
    key: "leisure",
    category: "Leisure and culture",
    merchants: ["Paper Fox Books", "Cinema Aurora Verde"],
    count: [1, 3],
    amount: [900, 4_200],
    busy: [12],
  },
  {
    key: "travel",
    category: "Travel",
    merchants: ["Swallowtail Trains", "Pensione Tre Lanterne"],
    count: [2, 4],
    amount: [6_000, 32_000],
    months: [4, 8, 12],
  },
  { key: "other", category: "Other", merchants: [null, "Tinker's Hardware"], count: [0, 2], amount: [500, 6_500] },
];

/** Net amounts, as received. The freelance client pays nothing in August: a gap. */
const INCOME = [
  { key: "salary", source: "Salary", kind: "work", amount: 218_000, yearly: 0.025 },
  {
    key: "freelance",
    source: "Freelance work",
    kind: "work",
    amount: 64_000,
    spread: 0.35,
    months: [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12],
  },
  { key: "bonus", source: "Year-end bonus", kind: "work", amount: 120_000, months: [12] },
];

/**
 * What they own from `since` on: `worth(age, random)` is the balance `age`
 * months later, `paid(age)` what they put in. With `every`, someone writes
 * the balance down only that often.
 */
const ACCOUNTS = [
  {
    key: "everyday",
    account: "Everyday account",
    class: "cash",
    since: "2020-01",
    worth: (_age, random) => 340_000 + random() * 190_000,
  },
  {
    key: "savings",
    account: "Rainy day savings",
    class: "cash",
    since: "2020-01",
    every: 3,
    worth: (age) => 600_000 + age * 14_000,
  },
  {
    key: "fund",
    account: "World index fund",
    class: "investments",
    since: "2021-03",
    paid: (age) => 200_000 + age * 25_000,
    worth: (age, random) => (200_000 + age * 25_000) * (1 + age * 0.0024 + Math.sin(age / 5) * 0.06 + random() * 0.03),
  },
  {
    key: "pension",
    account: "Lantern pension plan",
    class: "pension",
    since: "2020-01",
    paid: (age) => 300_000 + age * 12_000,
    worth: (age, random) => (300_000 + age * 12_000) * (1 + age * 0.0015 + random() * 0.01),
  },
  {
    key: "car",
    account: "Blue hatchback",
    class: "vehicle",
    since: "2022-05",
    worth: (age) => 1_450_000 * 0.985 ** age,
  },
  // Valued once a year.
  {
    key: "cabin",
    account: "Cabin by the lake",
    class: "property",
    since: "2023-04",
    worth: (age) => 9_500_000 * 1.015 ** Math.floor(age / 12),
  },
];

/** What they borrowed for the car and the cabin: the money came the month before the first instalment. */
const LOANS = [
  {
    since: "2022-05",
    name: "Hatchback loan",
    kind: "loan",
    principal: 900_000,
    rate: 0.049,
    instalments: 60,
    firstMonth: "2022-06",
  },
  {
    since: "2023-04",
    name: "Cabin mortgage",
    kind: "mortgage",
    principal: 6_000_000,
    rate: 0.031,
    instalments: 180,
    firstMonth: "2023-05",
  },
];

/**
 * What they trade themselves, apart from the fund above: one purchase every
 * `every` months of about `amount`, on the 10th. `worth(age, random)` is a
 * unit's price in currency units, `age` months after `since`.
 */
const HOLDINGS = [
  {
    since: "2022-01",
    instrument: { symbol: "LRKFD", exchange: "XMIL" },
    name: "Larkfield World Shares",
    every: 3,
    amount: 90_000,
    dividend: 6,
    worth: (age, random) => 52 * (1 + age * 0.006 + Math.sin(age / 4) * 0.09 + random() * 0.04),
  },
  {
    since: "2022-07",
    instrument: { symbol: "MTHWG", exchange: "XETR" },
    name: "Mothwing Short Bonds",
    every: 6,
    amount: 60_000,
    worth: (age, random) => 98 * (1 + age * 0.002 + random() * 0.01),
  },
];

/** A generator of numbers in [0, 1) that depends only on `text` (FNV-1a into mulberry32). */
function randomFrom(text) {
  let state = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) state = Math.imul(state ^ text.charCodeAt(i), 0x01000193);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const between = (random, [low, high]) => low + Math.floor(random() * (high - low + 1));
const pad = (value, length = 2) => String(value).padStart(length, "0");
const daysIn = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

function monthsUpTo(last, count) {
  const end = Number(last.slice(0, 4)) * 12 + Number(last.slice(5)) - 1;
  return Array.from({ length: count }, (_, i) => {
    const index = end - count + 1 + i;
    return { year: Math.floor(index / 12), month: (index % 12) + 1 };
  });
}

// Prices drift from a fixed year, so an older month never changes.
const drifted = (amount, yearly = 0, year) => amount * (1 + yearly) ** (year - 2020);

function regularAmount(entry, random, year) {
  const spread = entry.spread ? 1 + (random() * 2 - 1) * entry.spread : 1;
  return Math.round(drifted(entry.amount, entry.yearly, year) * spread);
}

const happensIn = (entry, month) => !entry.months || entry.months.includes(month);

function expensesOf({ year, month }, seed) {
  const id = `${pad(year, 4)}-${pad(month)}`;
  const on = (day) => `${id}-${pad(Math.min(day, daysIn(year, month)))}`;
  const rows = [];
  const add = (key, row) => rows.push({ externalId: `${id}/${key}`, description: null, precision: "day", ...row });

  for (const entry of REGULAR.filter((e) => happensIn(e, month))) {
    const { key, category, merchant, day, description = null } = entry;
    const amount = regularAmount(entry, randomFrom(`${seed}/${id}/${key}`), year);
    add(key, { date: on(day ?? 1), precision: day ? "day" : "month", amount, category, merchant, description });
  }
  for (const entry of VARIABLE.filter((e) => happensIn(e, month))) {
    const random = randomFrom(`${seed}/${id}/${entry.key}`);
    const count = between(random, entry.count) * (entry.busy?.includes(month) ? 2 : 1);
    for (let i = 1; i <= count; i++)
      add(`${entry.key}-${i}`, {
        date: on(between(random, [1, daysIn(year, month)])),
        amount: between(random, entry.amount),
        category: entry.category,
        merchant: entry.merchants[between(random, [0, entry.merchants.length - 1])],
      });
  }
  // Something bought at Christmas goes back every January.
  if (month === 1)
    add("refund", {
      date: on(9),
      amount: -between(randomFrom(`${seed}/${id}/refund`), [2_500, 6_000]),
      category: "Clothing and personal care",
      merchant: "Thimble & Thread",
      description: "Returned jacket",
    });
  return rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.externalId < b.externalId ? -1 : 1));
}

function incomeOf({ year, month }, seed) {
  const id = `${pad(year, 4)}-${pad(month)}`;
  return INCOME.filter((e) => happensIn(e, month)).map((entry) => ({
    externalId: `${id}/${entry.key}`,
    month: id,
    source: entry.source,
    kind: entry.kind,
    amount: regularAmount(entry, randomFrom(`${seed}/${id}/${entry.key}`), year),
  }));
}

function balancesOf({ year, month }, seed) {
  const id = `${pad(year, 4)}-${pad(month)}`;
  return ACCOUNTS.flatMap(({ key, account, class: assetClass, since, every = 1, paid, worth }) => {
    const age = (year - Number(since.slice(0, 4))) * 12 + month - Number(since.slice(5));
    if (age < 0 || age % every !== 0) return [];
    return [
      {
        externalId: `${id}/${key}`,
        month: id,
        account,
        class: assetClass,
        liquid: ["cash", "investments"].includes(assetClass),
        balance: Math.round(worth(age, randomFrom(`${seed}/${id}/${key}`))),
        ...(paid ? { costBasis: paid(age) } : {}),
      },
    ];
  });
}

/** The month's trades and dividends, and what a unit of each holding was worth on the 10th and at its end. */
function portfolioOf({ year, month }, seed) {
  const id = `${pad(year, 4)}-${pad(month)}`;
  const [trades, prices] = [[], []];
  for (const { since, instrument, every, amount, dividend, worth } of HOLDINGS) {
    const { symbol } = instrument;
    const age = (year - Number(since.slice(0, 4))) * 12 + month - Number(since.slice(5));
    if (age < 0) continue;
    const priceAt = (day, at) => Math.round(worth(at, randomFrom(`${seed}/${id}/${symbol}/${day}`)) * 10_000) / 10_000;
    const last = daysIn(year, month);
    const bought = priceAt(10, age);
    prices.push({ date: `${id}-10`, ...instrument, price: bought });
    prices.push({ date: `${id}-${last}`, ...instrument, price: priceAt(last, age + 0.6) });
    const row = { instrument, quantity: 0, fees: 0 };
    if (age % every === 0) {
      const quantity = Math.round(amount / 100 / bought);
      const trade = { quantity, amount: Math.round(quantity * bought * 100), fees: 250 };
      trades.push({ externalId: `${id}/${symbol}-buy`, date: `${id}-10`, ...row, kind: "buy", ...trade });
    }
    if (dividend && age > 0 && age % dividend === 0)
      trades.push({
        ...{ externalId: `${id}/${symbol}-dividend`, date: `${id}-20`, ...row },
        ...{ kind: "dividend", amount: age * 110 },
      });
  }
  return { trades, prices };
}

/**
 * `months` months of an invented household, the last one being `today`'s,
 * cut at `today` as a month in progress is. The same arguments give the same
 * household. Money is in minor units of a two-decimal currency.
 */
export function household({ today, months = 36, seed = "tansu" }) {
  const month = String(today).slice(0, 7);
  const valid = DAY.test(today) && MONTH.test(month) && Number(today.slice(8)) >= 1;
  if (!valid || Number(today.slice(8)) > daysIn(Number(today.slice(0, 4)), Number(today.slice(5, 7))))
    throw new RangeError(`household: today must be a real date, YYYY-MM-DD, not "${today}"`);
  if (!Number.isInteger(months) || months < 1 || months > 600)
    throw new RangeError(`household: months must be a whole number from 1 to 600, not ${months}`);
  const range = monthsUpTo(month, months);
  const portfolio = range.map((m) => portfolioOf(m, seed));
  const past = (rows) => rows.filter(({ date }) => date <= today);
  return {
    seed,
    today,
    expenses: range.flatMap((m) => expensesOf(m, seed)).filter((row) => row.date <= today),
    income: range.flatMap((m) => incomeOf(m, seed)),
    balances: range.flatMap((m) => balancesOf(m, seed)),
    loans: LOANS.filter(({ since }) => since <= month).map(({ since: _since, ...loan }) => loan),
    instruments: HOLDINGS.filter(({ since }) => since <= month).map(({ instrument, name }) => ({
      ...instrument,
      name,
    })),
    trades: past(portfolio.flatMap(({ trades }) => trades)),
    prices: past(portfolio.flatMap(({ prices }) => prices)),
  };
}
