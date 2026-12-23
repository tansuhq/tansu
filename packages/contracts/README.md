# @tansuhq/contracts

The typed, versioned contracts through which [Tansu](https://github.com/tansuhq/tansu) plugins share data without knowing each other: expenses, income, balances, liabilities, prices, tax and pension rules.

- `@tansuhq/contracts`: each contract's schemas and types, and the money and month primitives.
- `@tansuhq/contracts/conformance`: the suite a provider runs in its own tests to show that it keeps the contract.

Money is a whole number of minor units and a month is `YYYY-MM`. A breaking change to a contract is a new contract with a new number. Every contract is described in the [reference](https://github.com/tansuhq/tansu/blob/main/docs/contracts/v1.md).

MIT.
