# The independence model

What `plugins/fi` computes, in which order, and where it simplifies. It answers two questions: how long would your assets last if work ended in a given month, and from when could they pay for your life. It is a projection from the parameters you choose, not a forecast and not financial advice.

## What it reads

The plugin stores nothing. At every request it reads, through contracts only:

| From | What it takes |
|---|---|
| `monthly-expenses@1` | spending by month, and its fixed part |
| `monthly-income@1` | income by month and source, with the kind of each source |
| `asset-balances@1` | what each account holds, and what was paid for it |
| `liabilities@1` | the instalments of loans, past and still due, and what is owed on cards |
| `net-worth-series@1` | the net worth of this month, to show beside the rest |
| `income-tax@1`, `capital-gains-tax@1`, `state-pension-estimate@1`, `pension-fund-rules@1` | the country's rules, each optional |

An AI assistant asks the same question through the `fi_projection` tool: the same figures, with the changes it passes counted for that answer alone.

Without a country pack the simulation still runs, with no taxes and no pensions, and the page says which rules are missing. The Italian ones are in [`country-it`](../../country-it/docs/rules.md).

Spending, income and savings use complete months only. Balances are those of the current month.

### Where the household is now

One odd month must not set the starting point, so a monthly series is read as a level: the mean of the last twelve months, then a moving average of that mean in which a month loses half its weight every three. The simulation takes from this level the spending, the monthly savings and the income that goes on after work. The last two are parameters: a value in the settings, or on the slider, replaces the level.

### Three pots

- **Investments**: accounts of the class `investments`, at market value, with what was paid for them.
- **Cash**: every other liquid account, less what is owed on cards. If the cards owe more than the cash, the difference is taken from the investments.
- **Pension fund**: accounts of the class `pension`, with the part that was paid in.

Homes, vehicles and any other account that is not liquid are left out, and so are the loans against them: their instalments are in the spending until they end. The three pots together are "your assets" on the page.

## The simulation

It starts from today's three pots and moves one month at a time, to the last month asked for or to the one the money runs out. Every amount is nominal: what a price will be then, inflation included. A yearly rate `r` becomes the monthly rate `(1 + r)^(1/12) − 1`.

In each month, in this order:

1. **What is invested grows.** Investments grow by their return. The pension fund grows by its own, less the tax on returns, until it starts to pay an income. Cash earns nothing.
2. **A month of work** adds the contribution to the pension fund, the employer's part included, and the monthly savings to the investments. Negative savings are taken from the pots, as in step 5. The month ends here: salary and spending are not simulated while work lasts, only what they leave.
3. **A month without work** costs the level of spending, grown from today by the yearly growth of spending, plus the loan instalments due in that month. Instalments do not grow, and they end with the loan.
4. **What comes in**: the other income, always the same amount; the state pension from its first month, net of income tax and raised by inflation from today's prices; what the pension fund pays, less its tax.
5. **The pots pay the rest**: cash first, then investments. What is sold covers the tax on its own gain: to receive `x` the plugin sells `x / (1 − tax × gain share)`, where the gain share is the part of the investments nobody paid for. When more comes in than goes out, the rest is invested.

The money has run out in the month in which cash and investments are both empty and something was still to pay. The simulation stops there, even if the pension fund still holds something it cannot pay yet.

### The pension fund

The country's rules answer with the windows in which the fund may pay, given the month work ends and the month the state pension starts. Two parameters choose among them:

- **Early income**: a monthly income before the state pension, where the rules allow one. When its time is already over, the fund waits for retirement.
- **Redemption**: money taken out for having stopped work, where the rules allow it. Only redemptions due before the income starts are taken.

No window starts before the month after `max(work end, current month)`: a window that opened earlier cannot pay in the past. The income divides the fund in equal instalments over its window; a window without a length lasts to the last month simulated, so a longer simulation means smaller instalments. Each payment carries the same share of paid-in money as the fund has, and that share is taxed at the rate for the whole years of membership; without the month of joining, the highest rate applies.

Without a date for the state pension the fund never pays, because its windows count from there.

## Progress and the date of independence

The **target** is a year of spending divided by the withdrawal rate, month by month, from the level of spending known in that month. **Progress** is what the three pots hold as a share of it.

The **date of independence** is the first month in which the pots reach the target. When it has not come yet, the plugin projects both lines for up to 50 years: the pots grow by the return on investments and by the monthly savings, the target by the growth of spending. The comparison with a year ago repeats the computation with what was known then and with today's parameters.

The **monthly withdrawal** is the withdrawal rate applied to the pots, after the tax due if every investment were sold today, over twelve months.

The **runway** divides the pots by the monthly level of spending, all of it or the fixed part: nothing comes in and nothing grows. It needs twelve months of history. **If all income stopped today** is the simulation again, with work ended now, fixed spending only, redemptions taken, and no other income or state pension.

The growth your own spending has shown, up to three years back, appears beside the slider for comparison. The simulation never uses it.

## When it does not answer

A parameter that is missing or unusable stops what depends on it, and the page names it: the plugin never replaces it with a guess. The two dates stop only the simulation. Everything else, expenses and accounts included, stops every figure. The one exception is the redemption switch, which falls back to off.

## Where it simplifies

"Rosier" means that the real result would probably be worse than the one shown, "gloomier" that it would be better.

| Simplification | Direction |
|---|---|
| Returns are the same every month. In reality the order of good and bad years matters, most of all just after work ends. | rosier |
| Cash earns nothing. | gloomier |
| The pension fund earns nothing once it pays an income. | gloomier |
| The pension fund counts in full in progress, runway and monthly withdrawal, though it can be closed for years. | rosier |
| The monthly withdrawal takes off no tax on the pension fund. | rosier |
| The tax on gains uses one average cost for all the investments, and one rate, that of equities. Which holding you sell first can move it either way; bonds taxed less make it gloomier. | either |
| That same average lets a loss on one investment lower the tax on another. | rosier |
| Investments without a recorded cost count as having no gain. The page says so. | rosier |
| A pension fund without a recorded amount paid in is taxed as if all of it were paid in. The page says so. | gloomier |
| Other income stays the same amount for life: it neither grows nor ends. | either |
| Income tax is worked out on the state pension alone, without other income. | rosier |
| The state pension is taxed with the rules known today, and its net amount follows inflation. | either |
| Savings during work stay the same amount: neither salary nor spending moves them. | either |
| A loan that ends during work does not raise the savings. | gloomier |
| Loans follow the schedule in `liabilities@1`: a variable rate that changes later is not foreseen. | either |
| Contributions to the pension fund stay the same amount, and their income-tax relief is not counted. | gloomier |
| Homes and other illiquid assets are never sold. | gloomier |
| Spending does not change with age: no care costs, no quieter years. | either |
| Rules are the ones the country pack knows today, for every future year. | either |
