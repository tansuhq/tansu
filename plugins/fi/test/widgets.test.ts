import { readdirSync, readFileSync } from "node:fs";
import { chartDataSchema, resolveSpec } from "@tansuhq/ui/spec";
import { describe, expect, it } from "vitest";
import { household, RULES, start, viewer } from "./helpers.ts";

const dir = new URL("../ui/", import.meta.url);
const read = (name: string): unknown => JSON.parse(readFileSync(new URL(name, dir), "utf8"));

async function get(path: string, config: Record<string, unknown> = {}, invented = {}) {
  const harness = await start(config, { ...household(invented), ...RULES });
  const response = await harness.request(path, { user: viewer });
  expect(response.status).toBe(200);
  const body = await response.json();
  harness.close();
  return body;
}

describe("the Home widgets", () => {
  it("are valid specs", () => {
    const reader = (path: string) => read(path.replace(/^ui\//, ""));
    for (const name of readdirSync(dir))
      expect(resolveSpec("widget", `ui/${name}`, reader), name).toMatchObject({ ok: true });
  });

  it("answer without the dates only the simulation needs", async () => {
    const progress = (await get("/kpi/progress")) as { value: number; previous: number };
    expect(progress.value).toBeCloseTo(1 / 3);
    expect(progress.previous).toBeCloseTo(1 / 3);
    // 4% of 100,000.00 over twelve months.
    expect(await get("/kpi/withdrawal")).toEqual({ value: 33_333 });
    const runway = (await get("/kpi/runway")) as { value: number; previous: number };
    expect([runway.value, runway.previous]).toEqual([100, 100]);
    const chart = chartDataSchema("line").parse(await get("/chart/trajectory"));
    expect(chart).toHaveProperty("x");
  });

  it("have no value, rather than a wrong one, without data", async () => {
    const empty = { expenses: [], accounts: [] };
    expect(await get("/kpi/progress", {}, empty)).toEqual({ value: null, previous: null });
    expect(await get("/kpi/withdrawal", {}, empty)).toEqual({ value: null });
    expect(await get("/kpi/runway", {}, empty)).toEqual({ value: null, previous: null });
    expect(await get("/chart/trajectory", {}, empty)).toMatchObject({ x: [] });
  });
});
