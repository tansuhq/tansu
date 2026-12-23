import { statePensionEstimateConformance } from "@tansuhq/contracts/conformance";
import { describe, expect, it } from "vitest";
import { adjustmentMonths, coefficient } from "../src/pension-schedule.ts";
import { estimate, type Person, readPerson } from "../src/state-pension.ts";
import { conforms, start } from "./helpers.ts";

// An invented career, nobody's.
const person: Person = {
  birthMonth: "1990-06",
  contributions: 10_000_000,
  contributionsAt: "2026-05",
  weeks: 400,
  yearlySalary: 10_000_000,
  otherPensions: 130_000,
  revaluation: 0.005,
};
const ask = { workEnds: "2040-12", salaryGrowth: 0, asOf: "2026-12", claim: "standard" } as const;
const label = (answer: ReturnType<typeof estimate>, name: string) =>
  answer.assumptions.find((assumption) => assumption.label === `country-it:pension.${name}`)?.value;

describe("state-pension-estimate@1 conformance", () => conforms(statePensionEstimateConformance, { ...person }));

describe("the calendar", () => {
  it("adds the decreed months, then the State's projection, every two years", () => {
    const expected: [number, number][] = [
      [2025, 0],
      [2026, 0],
      [2027, 1],
      [2028, 3],
      [2029, 6],
      [2030, 6],
      [2031, 8],
      [2040, 14],
      [2050, 24],
      [2060, 33],
      [2070, 39],
      [2079, 45],
    ];
    for (const [year, months] of expected) expect(adjustmentMonths(year), String(year)).toBe(months);
    for (let year = 2026; year < 2120; year++)
      expect(adjustmentMonths(year + 1)).toBeGreaterThanOrEqual(adjustmentMonths(year));
  });

  it("reads each decree's coefficient, by the month, and lowers it from 2029 on", () => {
    expect(coefficient(67 * 12, 2026)).toBeCloseTo(0.05608, 10);
    expect(coefficient(67 * 12, 2028)).toBeCloseTo(0.05514, 10);
    expect(coefficient(67 * 12 + 6, 2027)).toBeCloseTo((0.05514 + 0.05707) / 2, 10);
    expect(coefficient(50 * 12, 2027)).toBeCloseTo(0.04153, 10);
    expect(coefficient(80 * 12, 2027)).toBeCloseTo(0.06382, 10);
    expect(coefficient(67 * 12, 2029)).toBeLessThan(0.05514);
    expect(coefficient(67 * 12, 2029)).toBe(coefficient(67 * 12, 2030));
    // Fourteen years on, down as much as in the fourteen before.
    expect(coefficient(65 * 12, 2041) / 0.05166).toBeCloseTo(5.166 / 5.435, 10);
  });
});

describe("the estimate", () => {
  it("starts on the same date whenever work ends", () => {
    for (const workEnds of ["2030-12", "2045-12", "2057-02"]) {
      const { payments } = estimate(person, { ...ask, workEnds });
      expect(payments.map(({ from }) => from)).toEqual(["2060-04"]);
    }
  });

  it("is contributions times the coefficient, plus the other pensions", () => {
    // No revaluation, no more work: the contributions as they stand.
    const still = { ...person, revaluation: 0 };
    const [payment] = estimate(still, { ...ask, workEnds: "2026-05" }).payments;
    const rate = coefficient(69 * 12 + 10, 2060);
    expect(payment?.annualGross).toBe(Math.round(10_000_000 * rate) + 130_000);
    // Seven months more, 30 weeks of 52, at 33% of the salary.
    const [longer] = estimate(still, { ...ask, workEnds: "2026-12" }).payments;
    expect(longer?.annualGross).toBe(Math.round((10_000_000 + (3_300_000 * 30) / 52) * rate) + 130_000);
  });

  it("revalues to the year before the pension, and grows the salary when asked", () => {
    const first = (one: Person, salaryGrowth = 0) =>
      estimate({ ...one, otherPensions: 0 }, { ...ask, workEnds: "2026-05", salaryGrowth }).payments[0]?.annualGross ??
      0;
    expect(first(person) / first({ ...person, revaluation: 0 })).toBeCloseTo(1.005 ** 33, 5);
    const grown = estimate(person, { ...ask, salaryGrowth: 0.01 }).payments[0]?.annualGross ?? 0;
    expect(grown).toBeGreaterThan(estimate(person, ask).payments[0]?.annualGross ?? 0);
  });

  it("counts pay up to the ceiling only", () => {
    const at = (yearlySalary: number) => estimate({ ...person, yearlySalary }, ask).payments;
    expect(at(16_000_000)).toEqual(at(12_229_500));
    expect(at(12_000_000)).not.toEqual(at(12_229_500));
  });

  it("caps the early pension until the old-age date, where the other pensions join", () => {
    const { payments } = estimate(person, { ...ask, workEnds: "2057-02", claim: "earliest" });
    expect(payments.map(({ from }) => from)).toEqual(["2057-03", "2060-04"]);
    expect(payments[0]?.annualGross).toBe(5 * 61_185 * 13);
    expect(payments[1]?.annualGross).toBeGreaterThan((payments[0]?.annualGross ?? 0) + 130_000);
  });

  it("pays the old-age pension when the early one is closed, and says why", () => {
    const short = estimate(person, { ...ask, workEnds: "2027-12", claim: "earliest" });
    expect(short.payments).toEqual(estimate(person, { ...ask, workEnds: "2027-12" }).payments);
    // 400 weeks, 30 of 2026 and 52 of 2027; twenty years and the adjustment of 2056.
    expect(label(short, "earlyShortYears")).toBe("9.3 / 22.4");
    const poor = { ...person, yearlySalary: 1_000_000, contributions: 1_000_000 };
    const small = estimate(poor, { ...ask, workEnds: "2057-02", claim: "earliest" });
    expect(small.payments).toHaveLength(1);
    expect(Number(label(small, "earlyShortAmount"))).toBeLessThan(1);
    expect(label(estimate(poor, { ...ask, workEnds: "2057-02" }), "earlyShortAmount")).toBeUndefined();
  });

  it("starts next month for who is past the date", () => {
    const at = (asOf: string) =>
      estimate(person, { ...ask, workEnds: "2057-02", claim: "earliest", asOf }).payments.map(({ from }) => from);
    expect(at("2057-02")).toEqual(["2057-03", "2060-04"]);
    expect(at("2058-01")).toEqual(["2058-02", "2060-04"]);
    expect(at("2060-03")).toEqual(["2060-04"]);
    expect(at("2070-01")).toEqual(["2070-02"]);
  });
});

it("needs every field but the two with a default", async () => {
  const { otherPensions: _o, revaluation: _r, ...needed } = person;
  expect(readPerson(needed)).toEqual({ ...person, otherPensions: 0 });
  for (const field of Object.keys(needed)) expect(readPerson({ ...needed, [field]: undefined }), field).toBeNull();
  const harness = await start(needed);
  await harness.dispatch("config.changed", {} as never);
  expect(harness.emitted.map(({ contractId }) => contractId)).toContain("state-pension-estimate@1");
  harness.close();
});
