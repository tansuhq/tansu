import type { IngestFixture, IngestProbe, StoredRow } from "../src/conformance/index.ts";
import {
  type ContractImplementation,
  checkRows,
  type defineIngestion,
  type IngestResult,
  type ReleaseResult,
  validatingClient,
} from "../src/index.ts";

type Contract = ReturnType<typeof defineIngestion>;
type Batch = Parameters<ContractImplementation<Contract>["ingest"]>[0];
type State<Row> = { rows: StoredRow<Row>[]; events: { contractId: string; months?: string[] }[] };
export type Ingest<Row> = (batch: Batch, state: State<Row>) => IngestResult;

/** What sets one ingestion contract's rows apart from another's. */
export type RowType<Row> = {
  schema: Parameters<typeof checkRows<Row>>[1];
  month: (row: Row) => string;
  /** The row as it is stored next to `rows`: under the names, and what goes with them, already there. */
  settle: (row: Row, rows: readonly Row[]) => Row;
  /** The query contract the event names. */
  changes: string;
};

/** The simplest correct handler: rows in an array. `flaw` breaks it in one way. */
export const handler =
  <Row extends object>({ schema, month, settle, changes }: RowType<Row>, flaw?: string): Ingest<Row> =>
  (batch, state) => {
    const { rows, rejected } = checkRows(batch, schema, month);
    const result = { inserted: 0, updated: 0, unchanged: 0, deleted: 0 };
    const months = new Set<string>();
    for (const { externalId, ...fields } of rows) {
      const parsed = fields as unknown as Row;
      const row =
        flaw === "splits names"
          ? parsed
          : settle(
              parsed,
              state.rows.map((s) => s.row),
            );
      const found = state.rows.find(
        (s) =>
          (flaw === "mixes sources" ? s.source !== null : s.source === batch.source) && s.externalId === externalId,
      );
      if (!found) {
        state.rows.push({ source: batch.source, externalId, row });
        result.inserted++;
        months.add(month(row));
      } else if (JSON.stringify(found.row) === JSON.stringify(row) && flaw !== "always updates") result.unchanged++;
      else {
        if (flaw !== "forgets the old month") months.add(month(found.row));
        months.add(month(row));
        found.row = row;
        result.updated++;
      }
    }
    if (batch.mode === "snapshot" || flaw === "deletes on upsert") {
      const sent = new Set((flaw === "deletes rejected rows" ? rows : batch.rows).map((row) => row.externalId));
      const { scope } = flaw === "ignores the scope" ? {} : batch;
      state.rows = state.rows.filter((s) => {
        const own = s.source === batch.source || (flaw === "deletes rows entered by hand" && s.source === null);
        const inScope = !scope || (month(s.row) >= scope.from && month(s.row) <= scope.to);
        if (!own || !inScope || (s.externalId !== null && sent.has(s.externalId))) return true;
        result.deleted++;
        months.add(month(s.row));
        return false;
      });
    }
    if (months.size > 0 || flaw === "always emits") state.events.push({ contractId: changes, months: [...months] });
    return {
      ...result,
      rejected:
        flaw === "hides rejections"
          ? []
          : rejected.map((r) => ({ externalId: r.externalId, reason: `x:${r.problem}` })),
    };
  };

type Release<Row> = (query: { source: string }, state: State<Row>) => ReleaseResult;

/** The month of any contract's row, and the place it takes by hand where only one fits. */
type AnyRow = { month?: string; date?: string; account?: string; liability?: string };
const monthOf = ({ month, date = "" }: AnyRow) => month ?? date.slice(0, 7);
const placeOf = ({ month, account, liability }: AnyRow) =>
  account || liability ? `${account ?? liability} ${month}` : undefined;

/** The simplest correct `release`. `flaw` breaks it in one way. */
export const releaser =
  <Row extends object>(flaw?: string): Release<Row> =>
  ({ source }, state) => {
    const places = new Set(state.rows.filter((s) => s.source === null).map((s) => placeOf(s.row)));
    const months = new Set<string>();
    const result = { released: 0, dropped: 0 };
    for (const stored of [...state.rows].reverse()) {
      if (flaw === "releases every source" ? stored.source === null : stored.source !== source) continue;
      months.add(monthOf(stored.row));
      const place = placeOf(stored.row);
      if (place && places.has(place) && flaw !== "keeps two in one place") {
        state.rows.splice(state.rows.indexOf(stored), 1);
        result.dropped++;
        continue;
      }
      places.add(place);
      stored.source = null;
      if (flaw !== "keeps the external id") stored.externalId = null;
      result.released++;
    }
    if (months.size > 0 && flaw !== "releases in silence")
      state.events.push({ contractId: "x@1", months: [...months] });
    return result;
  };

/** Each way `releaser` can be broken, and the case that must notice. */
export const RELEASE_FLAWS: [string, RegExp][] = [
  ["releases every source", /no other's/],
  ["keeps the external id", /no other's/],
  ["releases in silence", /no other's/],
  ["keeps two in one place", /place is taken/],
];

/** Builds a suite's factory around `ingest`; without `validate` its client checks nothing. */
export const probe =
  <Row extends object>(contract: Contract, ingest: Ingest<Row>, validate = true, release = releaser<Row>()) =>
  ({ manual }: IngestFixture<Row>): IngestProbe<Row> => {
    const state: State<Row> = {
      rows: manual.map((row) => ({ source: null, externalId: null, row: { ...row } })),
      events: [],
    };
    const implementation = {
      ingest: (batch: Batch) => ingest(batch, state),
      release: (query: { source: string }) => release(query, state),
    };
    const client = validate
      ? validatingClient(contract, implementation, "reference")
      : {
          ingest: async (batch: Batch) => implementation.ingest(batch),
          release: async (query: { source: string }) => implementation.release(query),
        };
    return {
      ...(client as Pick<IngestProbe<Row>, "ingest" | "release">),
      stored: async () => structuredClone(state.rows),
      emitted: () => state.events,
    };
  };

/** Each way `handler` can be broken, and the case that must notice. */
export const FLAWS: [string, RegExp][] = [
  ["always updates", /comes twice/],
  ["always emits", /comes twice/],
  ["forgets the old month", /both its months/],
  ["deletes on upsert", /deletes nothing on upsert/],
  ["ignores the scope", /only within its scope/],
  ["mixes sources", /two sources apart/],
  ["deletes rows entered by hand", /entered by hand/],
  ["hides rejections", /rejects bad rows/],
  ["deletes rejected rows", /keeps the stored row/],
];
