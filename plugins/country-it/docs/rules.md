# The rules `country-it` applies

What the pack computes, which law says so, and what it leaves out. It is a model for planning, not advice: a CAF, a patronato or an accountant answers for a real case. Figures are in euro and were checked in December 2026.

## Income tax (`income-tax@1`)

One person, one kind of income for the whole year, no dependants, no other deductions.

| Rule | Source |
|---|---|
| 23% up to 28,000; 33% up to 50,000 (35% in 2025); 43% above | art. 11 TUIR; L. 207/2024; L. 199/2025 |
| Deductions by kind of income | art. 13 TUIR: par. 1 and 1.1 (employment), 3 and 3-bis (pension), 5 and 5-ter (self-employment) |
| A further deduction for employment between 20,000 and 40,000 | L. 207/2024, art. 1 par. 6 |
| Surtaxes, by band, and only for who owes national tax | D.Lgs. 446/1997 art. 50; D.Lgs. 360/1998 art. 1 |

- `gross` is taxable income. Social contributions are already out of a salary; a pension has none.
- The bands of the surtaxes are the user's to enter. Until then the answer lists them as not counted.
- **Left out:** the cash bonuses for low salaries (*trattamento integrativo* and the L. 207/2024 par. 4 sum), which are payments rather than tax; the flat-rate scheme for the self-employed (*regime forfettario*); regions that apply the last band's rate to the whole income; exemptions that end above a threshold.
- Years after 2026 use 2026's rules. The budget bill for 2027, not yet law when this was written, moves the 33% band up to 55,000 for that year alone.

## Capital gains (`capital-gains-tax@1`)

26%, or 12.5% on Italian government bonds and those treated alike (D.L. 66/2014, art. 3). A fund that holds such bonds pays less than 26% in part; the pack does not split it.

## State pension (`state-pension-estimate@1`)

For an **employee whose first contribution is after 1995**, all of whose pension is contributory:

```
yearly pension = contributions, revalued × transformation coefficient
```

A career that began earlier, or a self-employed one, follows other rules and is not estimated.

| Rule | Value | Source |
|---|---|---|
| Contributions | 33% of gross pay, up to 122,295 a year | L. 335/1995; INPS circular 6/2026 |
| Old-age pension | 67 years plus the adjustment, from the next month | D.L. 201/2011, art. 24 |
| Early pension | 64 years and 20 of contributions, both plus the adjustment, then three months' wait | D.L. 201/2011, art. 24 par. 11 |
| The early pension's least amount | 3 social allowances (546.24 a month), 3.2 from 2030 | same; L. 207/2024 |
| The early pension's cap, until the old-age date | 5 minimum pensions (611.85 a month) | same; L. 213/2023 |
| Coefficients | by age, 57 to 71 | decrees of 20 November 2024 and 16 October 2026 |

Nobody has decreed what follows, so the pack projects it from public figures:

| Projection | Value | From |
|---|---|---|
| Life-expectancy adjustment | 1 month in 2027, 3 in 2028 (decreed); 6 in 2029, 8 in 2031, 14 in 2040, 24 in 2050, 33 in 2060, 39 in 2070 | Ragioneria Generale dello Stato, report no. 27 on pension spending (2026) |
| Coefficients after 2028 | 0.36% lower a year | the coefficient at 65 in the decrees for 2013 (5.435%) and for 2027 (5.166%) |
| Revaluation above prices | 0.5% a year, a setting | the same report's average real growth from 2026 to 2070 |

- Amounts are gross and in today's prices.
- The user's own figures come from INPS's page "La mia pensione futura", under "Situazione attuale". Contributions worked out from past salaries come out too low: they miss the revaluation already earned.
- Other pensions start at the old-age date, also for who takes the early one.
- **Left out:** contributions paid abroad, which can open the early pension sooner; the lower least amount for mothers; survivors' pensions.

## Pension fund (`pension-fund-rules@1`)

| Rule | Value | Source |
|---|---|---|
| Severance pay into the fund | 6.91% of gross pay | art. 2120 c.c.; L. 297/1982 |
| Tax on returns | 20% a year | D.Lgs. 252/2005, art. 17 |
| Tax on payouts, on what was paid in | 15%, less 0.30 points for each whole year of membership after the 15th, down to 9% | art. 11 par. 6 |
| Early income (RITA) | from 5 years before the state pension; from 10, after 24 months without work | art. 11 par. 4 |
| Redemption without work | half after 12 months, the rest after 48 | art. 14 par. 2 |

- The part of the returns that comes from government bonds is taxed at 12.5% in law; the pack applies 20% to all of it.
- It takes for granted the 20 years of contributions that RITA's first route asks for, and the 5 of membership.
- At retirement the law limits the lump sum and offers several annuities; the pack says when the fund opens, and the consumer decides how to spread it.
