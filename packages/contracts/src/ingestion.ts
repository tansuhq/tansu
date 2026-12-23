import { z } from "zod";
import { defineContract } from "./define.ts";
import { type MonthRange, MonthRangeSchema } from "./time.ts";

// The envelope every ingestion contract shares (docs/contracts/v1.md,
// Ingestion contracts). The boundary checks the envelope only: one bad row
// must not refuse the batch, so the provider checks each row with
// `checkRows` and reports the bad ones in `rejected`.

export const MAX_INGEST_ROWS = 5000;

/** The connector's id and the user's name for the source: `google-sheets:household`. */
const SourceSchema = z.string().min(1).max(200);
const IngestRowSchema = z.looseObject({ externalId: z.string().min(1).max(500) });

export const IngestBatchSchema = z
  .object({
    source: SourceSchema,
    mode: z.enum(["upsert", "snapshot"]),
    /** Snapshot only: the months the batch covers completely. */
    scope: MonthRangeSchema.optional(),
    rows: z.array(IngestRowSchema).max(MAX_INGEST_ROWS),
  })
  .refine((batch) => batch.mode === "snapshot" || batch.scope === undefined, {
    message: "only a snapshot has a scope",
    path: ["scope"],
  });

/** What a connector sends: `Row` is the contract's own row. */
export type IngestBatch<Row> = {
  source: string;
  mode: "upsert" | "snapshot";
  scope?: MonthRange;
  rows: (Row & { externalId: string })[];
};

const CountSchema = z.int().min(0);
export const IngestResultSchema = z.object({
  inserted: CountSchema,
  updated: CountSchema,
  unchanged: CountSchema,
  deleted: CountSchema,
  /** `reason` is an i18n key in the provider's namespace. */
  rejected: z.array(
    z.object({ externalId: z.string().min(1), reason: z.string().regex(/^[a-z][a-z0-9-]*:[A-Za-z0-9_.-]+$/) }),
  ),
});
export type IngestResult = z.infer<typeof IngestResultSchema>;

/** What `release` did with a source's rows. */
export const ReleaseResultSchema = z.object({
  /** Rows that are now as if entered by hand. */
  released: CountSchema,
  /** Rows deleted because one entered by hand, or a later one, holds their place. */
  dropped: CountSchema,
});
export type ReleaseResult = z.infer<typeof ReleaseResultSchema>;

/** An ingestion contract: `single`, the shared envelope, and `release` for a source the user leaves behind. */
export const defineIngestion = <const Id extends string>(id: Id) =>
  defineContract({
    id,
    kind: "ingestion",
    cardinality: "single",
    methods: {
      ingest: { input: IngestBatchSchema, output: IngestResultSchema },
      release: { input: z.object({ source: SourceSchema }), output: ReleaseResultSchema },
    },
  });

export type RowProblem = "invalid" | "duplicate" | "out_of_scope";

/**
 * Splits a batch's rows into the ones to apply, parsed with the contract's
 * row schema, and the ones to reject: `invalid` against the schema, a
 * `duplicate` of an earlier row's external id, or `out_of_scope`, dated
 * outside the snapshot's months.
 */
export function checkRows<Row>(
  batch: z.infer<typeof IngestBatchSchema>,
  schema: z.ZodType<Row>,
  monthOf: (row: Row) => string,
): { rows: (Row & { externalId: string })[]; rejected: { externalId: string; problem: RowProblem }[] } {
  const rows: (Row & { externalId: string })[] = [];
  const rejected: { externalId: string; problem: RowProblem }[] = [];
  const seen = new Set<string>();
  for (const { externalId, ...fields } of batch.rows) {
    const reject = (problem: RowProblem) => rejected.push({ externalId, problem });
    if (seen.has(externalId)) {
      reject("duplicate");
      continue;
    }
    seen.add(externalId);
    const parsed = schema.safeParse(fields);
    if (!parsed.success) {
      reject("invalid");
      continue;
    }
    const month = monthOf(parsed.data);
    if (batch.scope && (month < batch.scope.from || month > batch.scope.to)) reject("out_of_scope");
    else rows.push({ ...parsed.data, externalId });
  }
  return { rows, rejected };
}
