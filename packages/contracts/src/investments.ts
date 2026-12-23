import { z } from "zod";
import { defineContract } from "./define.ts";
import { defineIngestion } from "./ingestion.ts";
import { NonNegativeMoneySchema } from "./money.ts";
import { IsoDateSchema } from "./time.ts";

// The price and investment contracts (docs/contracts/v1.md). Their
// conformance suites are in conformance/prices.ts and
// conformance/investments-ingest.ts.

/** What is traded. The symbol, with the exchange when one is given, tells instruments apart; the ISIN does not. */
export const InstrumentRefSchema = z.object({
  symbol: z.string().trim().toUpperCase().min(1).max(32),
  /** A market identifier code (ISO 10383), such as `XETR`. */
  exchange: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{4}$/)
    .optional(),
  isin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/)
    .optional(),
});
export type InstrumentRef = z.infer<typeof InstrumentRefSchema>;

/** A price, not `Money`: in units of its currency, and as fine as the market quotes it. */
export const PricePointSchema = z.object({ date: IsoDateSchema, close: z.number().positive() });
export type PricePoint = z.infer<typeof PricePointSchema>;

const CurrencySchema = z.string().regex(/^[A-Z]{3}$/);

export const PriceSeriesSchema = z.object({
  /** ISO 4217. */
  currency: CurrencySchema,
  /** Ascending, at most one a day, none after today in the instance's time zone. */
  closes: z.array(PricePointSchema),
  /** When the source was last asked with success. */
  asOf: z.iso.datetime(),
});
export type PriceSeries = z.infer<typeof PriceSeriesSchema>;

const PriceQuerySchema = z
  .object({ instrument: InstrumentRefSchema, from: IsoDateSchema, to: IsoDateSchema })
  .refine(({ from, to }) => from <= to, { message: "from must not be after to", path: ["to"] });

export const priceHistory = defineContract({
  id: "price-history@1",
  kind: "query",
  cardinality: "multi",
  priority: true,
  // Null: the provider does not know the instrument.
  methods: {
    history: { input: PriceQuerySchema, output: PriceSeriesSchema.nullable() },
    latest: {
      input: z.object({ instrument: InstrumentRefSchema }),
      output: PricePointSchema.extend({ currency: CurrencySchema }).nullable(),
    },
  },
});
export type PriceHistory = typeof priceHistory;

export const InvestmentKindSchema = z.enum(["buy", "sell", "dividend", "fee"]);
export type InvestmentKind = z.infer<typeof InvestmentKindSchema>;

const MAX_QUANTITY = 1e12;

/** One row of `investments.ingest@1`, without its `externalId`. */
export const InvestmentRowSchema = z
  .object({
    date: IsoDateSchema,
    /** Matched by symbol and exchange; created if missing. */
    instrument: InstrumentRefSchema,
    kind: InvestmentKindSchema,
    /** Units bought or sold; 0 for a dividend or a fee. */
    quantity: z.number().min(0).max(MAX_QUANTITY),
    /** The trade's value, the dividend or the fee. A buy of 0 adds units for nothing, as a split does. */
    amount: NonNegativeMoneySchema,
    /** What the broker took on top: a buy costs `amount + fees`, a sale brings `amount - fees`. */
    fees: NonNegativeMoneySchema.optional(),
  })
  .refine(({ kind, quantity }) => quantity > 0 === (kind === "buy" || kind === "sell"), {
    message: "a buy and a sale have units, a dividend and a fee have none",
    path: ["quantity"],
  });
export type InvestmentRow = z.infer<typeof InvestmentRowSchema>;

export const investmentsIngest = defineIngestion("investments.ingest@1");
export type InvestmentsIngest = typeof investmentsIngest;
