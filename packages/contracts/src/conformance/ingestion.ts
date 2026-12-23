import type { SingleClient } from "../define.ts";
import { type defineIngestion, type IngestBatch, type IngestResult, MAX_INGEST_ROWS } from "../ingestion.ts";
import type { IsoDate, Month } from "../time.ts";
import { same } from "./query.ts";
import { type ConformanceCase, expectRejection, expectThat } from "./suite.ts";

// The cases all ingestion contracts share (docs/contracts/v1.md, Ingestion
// contracts). Each contract gives its own rows; the provider's tests give a
// probe, because an ingestion contract alone cannot be read back.

/** What a provider seeds before a case: the instance's date and rows entered by hand. */
export type IngestFixture<Row> = { today: IsoDate; manual: readonly Row[] };

/** A stored row in the contract's own shape; `source` and `externalId` are null when entered by hand. */
export type StoredRow<Row> = { source: string | null; externalId: string | null; row: Row };

export type IngestProbe<Row> = SingleClient<ReturnType<typeof defineIngestion>> & {
  /** Every row the provider holds, in any order. */
  stored(): Promise<readonly StoredRow<Row>[]>;
  /** Every `contract.changed` emitted since the provider started. */
  emitted(): readonly { contractId: string; months?: readonly Month[] }[];
};

export type IngestSample<Row> = {
  today: IsoDate;
  monthOf(row: Row): Month;
  /** Four valid rows: two in one month, one in a later month, one in a month after that. */
  rows: readonly [Row, Row, Row, Row];
  /** `rows[0]` changed and moved to a month none of `rows` is in. */
  changed: Row;
  /** Rows the contract's row schema refuses. */
  invalid: readonly Record<string, unknown>[];
};

const SOURCE = "suite:one";
const OTHER = "suite:two";
const counts = { inserted: 0, updated: 0, unchanged: 0, deleted: 0 };

// Key order and an absent field written as null make no difference.
const canonical = (row: object) =>
  JSON.stringify(
    Object.entries(row)
      .filter(([, value]) => value !== undefined && value !== null)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );

export function ingestionCases<Row extends object>(
  sample: IngestSample<Row>,
): ConformanceCase<IngestFixture<Row>, IngestProbe<Row>>[] {
  const { rows, changed, monthOf } = sample;
  const [first, second, third, fourth] = rows.map((row, i) => ({ ...row, externalId: `r${i + 1}` })) as [
    Row & { externalId: string },
    Row & { externalId: string },
    Row & { externalId: string },
    Row & { externalId: string },
  ];
  const all = [first, second, third, fourth];
  const changedRow = { ...changed, externalId: "r1" };
  const oneMonth = { from: monthOf(first), to: monthOf(first) };
  const batch = (more: Partial<IngestBatch<Row>> = {}): IngestBatch<Row> => ({
    source: SOURCE,
    mode: "upsert",
    rows: all,
    ...more,
  });

  const expectResult = ({ rejected, ...got }: IngestResult, want: Partial<typeof counts>, what: string) => {
    expectThat(canonical(got) === canonical({ ...counts, ...want }), `${what}: the counts`);
    expectThat(rejected.length === 0, `${what}: nothing is rejected`);
  };
  const expectStored = async (
    probe: IngestProbe<Row>,
    want: readonly (Row & { externalId: string })[],
    what: string,
    source = SOURCE,
  ) => {
    const line = (externalId: string | null, row: object) => `${externalId} ${canonical(row)}`;
    const got = (await probe.stored()).filter((s) => s.source === source).map((s) => line(s.externalId, s.row));
    const wanted = want.map(({ externalId, ...row }) => line(externalId, row));
    expectThat(same(got.sort(), wanted.sort()), `${what}: the stored rows`);
  };
  /** Runs `act` and checks that the events it caused name exactly `months`; no months, no event. */
  const expectMonths = async (probe: IngestProbe<Row>, months: Month[], act: () => Promise<unknown>) => {
    const before = probe.emitted().length;
    await act();
    const events = probe.emitted().slice(before);
    if (months.length === 0) return expectThat(events.length === 0, "a batch that changes nothing emits nothing");
    expectThat(events.length > 0, "a batch that changes something emits contract.changed");
    for (const event of events)
      expectThat(
        same([...new Set(event.months)].sort(), [...new Set(months)].sort()),
        "the event names the months touched",
      );
  };

  const fixture: IngestFixture<Row> = { today: sample.today, manual: [] };
  type Run = (probe: IngestProbe<Row>) => Promise<void>;
  const testCase = (name: string, run: Run, from = fixture) => ({ name, fixture: from, run });
  const refuses = (name: string, bad: unknown) =>
    testCase(`refuses ${name}`, (probe) =>
      expectRejection(() => probe.ingest(bad as IngestBatch<Row>), "invalid_input", `${name} is invalid input`),
    );

  return [
    refuses("an unknown mode", { ...batch(), mode: "replace" }),
    refuses("an upsert with a scope", batch({ scope: oneMonth })),
    refuses("a row without an external id", { ...batch(), rows: [rows[0]] }),
    refuses(
      `more than ${MAX_INGEST_ROWS} rows`,
      batch({ rows: Array.from({ length: MAX_INGEST_ROWS + 1 }, (_, i) => ({ ...rows[0], externalId: `x${i}` })) }),
    ),
    testCase("inserts new rows and names their months", async (probe) => {
      await expectMonths(probe, all.map(monthOf), async () => {
        expectResult(await probe.ingest(batch()), { inserted: 4 }, "a first batch");
      });
      await expectStored(probe, all, "a first batch");
    }),
    testCase("changes nothing when a batch comes twice", async (probe) => {
      for (const mode of ["upsert", "snapshot"] as const) {
        await probe.ingest(batch({ mode }));
        await expectMonths(probe, [], async () => {
          expectResult(await probe.ingest(batch({ mode })), { unchanged: 4 }, `the same ${mode} again`);
        });
      }
      await expectStored(probe, all, "the same batch again");
    }),
    testCase("updates a changed row, names both its months and deletes nothing on upsert", async (probe) => {
      await probe.ingest(batch());
      const moved = { ...changed, externalId: first.externalId };
      await expectMonths(probe, [monthOf(first), monthOf(changed)], async () => {
        expectResult(await probe.ingest(batch({ rows: [moved] })), { updated: 1 }, "an upsert of one changed row");
      });
      await expectStored(probe, [moved, second, third, fourth], "an upsert of one changed row");
    }),
    testCase("deletes what a snapshot lacks, only within its scope", async (probe) => {
      await probe.ingest(batch());
      await expectMonths(probe, [monthOf(second)], async () => {
        const result = await probe.ingest(batch({ mode: "snapshot", scope: oneMonth, rows: [first] }));
        expectResult(result, { unchanged: 1, deleted: 1 }, "a snapshot of one month");
      });
      await expectStored(probe, [first, third, fourth], "a snapshot of one month");
    }),
    testCase("deletes what a snapshot without a scope lacks, down to an empty source", async (probe) => {
      await probe.ingest(batch());
      const one = await probe.ingest(batch({ mode: "snapshot", rows: [third] }));
      expectResult(one, { unchanged: 1, deleted: 3 }, "a whole snapshot");
      await expectStored(probe, [third], "a whole snapshot");
      expectResult(await probe.ingest(batch({ mode: "snapshot", rows: [] })), { deleted: 1 }, "an empty snapshot");
      await expectStored(probe, [], "an empty snapshot");
    }),
    testCase("keeps two sources apart when their external ids are the same", async (probe) => {
      await probe.ingest(batch());
      expectResult(await probe.ingest(batch({ source: OTHER })), { inserted: 4 }, "the second source");
      await probe.ingest(batch({ source: OTHER, mode: "snapshot", rows: [] }));
      await expectStored(probe, [], "the emptied source", OTHER);
      await expectStored(probe, all, "the first source");
    }),
    testCase("releases a source's rows as if entered by hand, and no other's", async (probe) => {
      await probe.ingest(batch());
      await probe.ingest(batch({ source: OTHER, rows: [changedRow] }));
      await expectMonths(probe, all.map(monthOf), async () => {
        const { released, dropped } = await probe.release({ source: SOURCE });
        expectThat(released === 4 && dropped === 0, "every row is released");
      });
      const stored = await probe.stored();
      const byHand = stored.filter((s) => s.source === null && s.externalId === null).map((s) => canonical(s.row));
      expectThat(same(byHand.sort(), [...rows].map(canonical).sort()), "the released rows, as they were");
      await expectStored(probe, [changedRow], "the other source", OTHER);
      await expectMonths(probe, [], async () => {
        const again = await probe.release({ source: SOURCE });
        expectThat(again.released === 0 && again.dropped === 0, "a source without rows has none to release");
      });
      expectResult(await probe.ingest(batch({ mode: "snapshot", rows: [] })), {}, "a snapshot after the release");
      expectThat((await probe.stored()).length === 5, "the source no longer reaches the rows it released");
    }),
    testCase(
      "never touches rows entered by hand",
      async (probe) => {
        const byHand = async () =>
          (await probe.stored())
            .filter((s) => s.source === null)
            .map((s) => canonical(s.row))
            .sort();
        const before = await byHand();
        expectThat(same(before, [...rows].map(canonical).sort()), "the fixture's rows are stored");
        expectResult(await probe.ingest(batch()), { inserted: 4 }, "rows equal to the ones entered by hand");
        await probe.ingest(batch({ mode: "snapshot", rows: [] }));
        expectThat(same(await byHand(), before), "rows entered by hand stay as they were");
      },
      { ...fixture, manual: rows },
    ),
    testCase("rejects bad rows with a reason and applies the others", async (probe) => {
      const bad = sample.invalid.map((row, i) => ({ ...row, externalId: `bad${i + 1}` }));
      const result = await probe.ingest({ ...batch(), rows: [first, ...bad, second] });
      expectThat(result.inserted === 2, "the valid rows apply");
      const ids = result.rejected.map(({ externalId }) => externalId).sort();
      expectThat(same(ids, bad.map(({ externalId }) => externalId).sort()), "every bad row is in `rejected`, once");
      await expectStored(probe, [first, second], "a batch with bad rows");
    }),
    testCase("rejects the second row with one external id, and a row outside the snapshot's scope", async (probe) => {
      const twice = await probe.ingest(batch({ rows: [first, { ...second, externalId: first.externalId }] }));
      expectThat(twice.inserted === 1 && twice.rejected.length === 1, "the first of two rows applies");
      const outside = await probe.ingest(batch({ mode: "snapshot", scope: oneMonth, rows: [first, third] }));
      expectThat(outside.unchanged === 1 && outside.rejected[0]?.externalId === third.externalId, "outside the scope");
      await expectStored(probe, [first], "after both batches");
    }),
    testCase("keeps the stored row when a snapshot's new version of it is rejected", async (probe) => {
      await probe.ingest(batch());
      const rowsWithBad = [{ ...sample.invalid[0], externalId: first.externalId }, second, third, fourth];
      const result = await probe.ingest({ ...batch({ mode: "snapshot" }), rows: rowsWithBad });
      expectThat(result.deleted === 0 && result.rejected.length === 1, "rejected, not deleted");
      await expectStored(probe, all, "a snapshot with a bad row");
    }),
  ];
}

/**
 * For a contract with one value by hand per name and month: what `release`
 * does when `first` and `later`, one source's rows, or `byHand` and `later`
 * share one.
 */
export const releaseIntoTakenPlaces = <Row extends object>(
  today: IsoDate,
  { byHand, taken, first, later }: { byHand: Row; taken: Row; first: Row; later: Row },
): ConformanceCase<IngestFixture<Row>, IngestProbe<Row>> => ({
  name: "drops a released row whose place is taken by hand, or by a later one of the same source",
  fixture: { today, manual: [byHand] },
  async run(probe) {
    const rows = [taken, first, later].map((row, i) => ({ ...row, externalId: `r${i + 1}` }));
    await probe.ingest({ source: SOURCE, mode: "upsert", rows });
    const { released, dropped } = await probe.release({ source: SOURCE });
    expectThat(released === 1 && dropped === 2, "one row is released, two are dropped");
    const stored = (await probe.stored()).map((s) => `${s.source} ${canonical(s.row)}`).sort();
    expectThat(same(stored, [byHand, later].map((row) => `null ${canonical(row)}`).sort()), "the rows that counted");
  },
});
