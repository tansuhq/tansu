import type { FormField, FormSpec } from "@tansuhq/ui/spec";
import { describe, expect, it } from "vitest";
import {
  type FormAction,
  formBody,
  formEvents,
  formReducer,
  formStart,
  initialValues,
  parseField,
  type SubmitResult,
  selectChoices,
  submitForm,
  submitResult,
} from "../src/blocks/form-logic.ts";

const field = (input: FormField["input"], extra: Partial<FormField> = {}): FormField =>
  ({ name: "a", label: "ledger:a", input, ...extra }) as FormField;

describe("parseField", () => {
  it("sends money in minor units, exactly, with either decimal mark", () => {
    expect(parseField(field("money"), "12,34", 2)).toEqual({ ok: true, value: 1234 });
    expect(parseField(field("money"), "0.1", 2)).toEqual({ ok: true, value: 10 });
    expect(parseField(field("money"), " -5 ", 2)).toEqual({ ok: true, value: -500 });
    expect(parseField(field("money"), "-0", 2)).toEqual({ ok: true, value: 0 });
    expect(parseField(field("money"), "1500", 0)).toEqual({ ok: true, value: 1500 });
    expect(parseField(field("money"), "1.005", 2)).toEqual({ ok: false, error: "validation.format" });
    expect(parseField(field("money"), "1.234,5", 2)).toEqual({ ok: false, error: "validation.format" });
    expect(parseField(field("money"), "999999999999999", 2)).toEqual({ ok: false, error: "validation.tooLarge" });
  });

  it("sends a percent as a rate and a number as typed, within the bounds", () => {
    expect(parseField(field("percent"), "12,5", 2)).toEqual({ ok: true, value: 0.125 });
    expect(parseField(field("percent"), "7", 2)).toEqual({ ok: true, value: 0.07 });
    expect(parseField(field("number"), "3.25", 2)).toEqual({ ok: true, value: 3.25 });
    expect(parseField(field("number"), "3e2", 2)).toEqual({ ok: false, error: "validation.format" });
    expect(parseField(field("number", { min: 1 }), "0", 2)).toEqual({ ok: false, error: "validation.tooSmall" });
    expect(parseField(field("money", { max: 1000 }), "10,01", 2)).toEqual({ ok: false, error: "validation.tooLarge" });
    expect(parseField(field("percent", { max: 1 }), "100", 2)).toEqual({ ok: true, value: 1 });
  });

  it("checks dates, months and text length", () => {
    expect(parseField(field("date"), "2026-02-28", 2)).toEqual({ ok: true, value: "2026-02-28" });
    expect(parseField(field("date"), "2026-02-30", 2)).toEqual({ ok: false, error: "validation.format" });
    expect(parseField(field("month"), "2026-13", 2)).toEqual({ ok: false, error: "validation.format" });
    expect(parseField(field("month"), "2026-12", 2)).toEqual({ ok: true, value: "2026-12" });
    expect(parseField(field("text", { maxLength: 3 }), " abc ", 2)).toEqual({ ok: true, value: "abc" });
    expect(parseField(field("text", { maxLength: 3 }), "abcd", 2)).toEqual({ ok: false, error: "validation.tooLong" });
    expect(parseField(field("textarea"), " two\nlines ", 2)).toEqual({ ok: true, value: " two\nlines " });
  });

  it("sends a select's choice with its own type, and refuses anything else", () => {
    const choices = { a: ["in", 2] };
    expect(parseField(field("select"), "2", 2, choices)).toEqual({ ok: true, value: 2 });
    expect(parseField(field("select"), "in", 2, choices)).toEqual({ ok: true, value: "in" });
    expect(parseField(field("select"), "3", 2, choices)).toEqual({ ok: false, error: "validation.choice" });
    expect(parseField(field("select"), "3", 2)).toEqual({ ok: false, error: "validation.choice" });
  });

  it("sends a toggle as a boolean, an empty optional field as null, and refuses an empty required one", () => {
    expect(parseField(field("toggle"), true, 2)).toEqual({ ok: true, value: true });
    expect(parseField(field("toggle"), "", 2)).toEqual({ ok: true, value: false });
    expect(parseField(field("text"), "  ", 2)).toEqual({ ok: true, value: null });
    expect(parseField(field("money", { required: true }), "", 2)).toEqual({ ok: false, error: "validation.required" });
    expect(parseField(field("text"), true, 2)).toEqual({ ok: true, value: null });
  });
});

const spec: Pick<FormSpec, "fields"> = {
  fields: [
    { name: "date", label: "ledger:date", input: "date", required: true },
    { name: "amount", label: "ledger:amount", input: "money", required: true },
    { name: "rate", label: "ledger:rate", input: "percent" },
    { name: "note", label: "ledger:note", input: "text" },
    { name: "done", label: "ledger:done", input: "toggle" },
  ],
};

describe("formBody", () => {
  it("builds the JSON body, with the edited row's id and version", () => {
    const values = { date: "2026-03-12", amount: "12,50", rate: "", note: "x", done: true };
    expect(formBody(spec, values, 2)).toEqual({
      ok: true,
      body: { date: "2026-03-12", amount: 1250, rate: null, note: "x", done: true },
    });
    expect(formBody(spec, values, 2, {}, { id: 7, version: 3 })).toMatchObject({
      ok: true,
      body: { id: 7, version: 3 },
    });
    const unversioned = formBody(spec, values, 2, {}, { id: "x" });
    expect(unversioned.ok && unversioned.body).toEqual(expect.not.objectContaining({ version: expect.anything() }));
  });

  it("names every field that is wrong", () => {
    expect(formBody(spec, { amount: "abc" }, 2)).toEqual({
      ok: false,
      errors: { date: "validation.required", amount: "validation.format" },
    });
  });
});

describe("initialValues", () => {
  const TODAY = "2030-03-01";
  it("starts blank, or from a row in the units the user types", () => {
    expect(initialValues(spec, 2, TODAY)).toEqual({ date: "", amount: "", rate: "", note: "", done: false });
    expect(
      initialValues(spec, 2, TODAY, {
        id: 1,
        date: "2026-03-12",
        amount: 1250,
        rate: 0.125,
        note: { x: 1 },
        done: true,
      }),
    ).toEqual({ date: "2026-03-12", amount: "12.50", rate: "12.5", note: "", done: true });
    expect(initialValues(spec, 0, TODAY, { id: 1, amount: 1500 }).amount).toBe("1500");
  });

  it("starts a new row from the defaults, and an edited one from what it has", () => {
    const fields: FormField[] = [
      { name: "day", label: "ledger:day", input: "date", default: "today" },
      { name: "month", label: "ledger:month", input: "month", default: "this-month" },
      { name: "kind", label: "ledger:kind", input: "select", options: [{ value: 2, label: "ledger:two" }], default: 2 },
    ];
    expect(initialValues({ fields }, 2, TODAY)).toEqual({ day: "2030-03-01", month: "2030-03", kind: "2" });
    expect(initialValues({ fields }, 2, TODAY, { id: 1, day: "2029-01-05", month: null })).toEqual({
      day: "2029-01-05",
      month: "",
      kind: "",
    });
  });
});

describe("submitResult", () => {
  it("reads success, a stale row, refused fields and other errors", () => {
    expect(submitResult(201, null)).toEqual({ kind: "done" });
    expect(submitResult(409, {})).toEqual({ kind: "stale" });
    expect(
      submitResult(422, { error: { code: "validation", message: "m", fields: { amount: "ledger:errors.big" } } }),
    ).toEqual({ kind: "fields", errors: { amount: "ledger:errors.big" } });
    expect(submitResult(422, { error: { code: "plugin_rejected", message: "no" } })).toEqual({
      kind: "failed",
      message: "no",
    });
    expect(submitResult(500, null)).toEqual({ kind: "failed", message: null });
    expect(submitResult(400, { error: { message: "x".repeat(400) } })).toEqual({
      kind: "failed",
      message: "x".repeat(300),
    });
  });
});

describe("submitForm", () => {
  const submit = { submit: { method: "PUT" as const, path: "entries/one", label: "ledger:save" } };

  it("sends JSON to the plugin's own API and reads the answer", async () => {
    let seen: { url: string; init: RequestInit | undefined } | undefined;
    const result = await submitForm(
      async (url, init) => {
        seen = { url, init };
        return Response.json({ ok: true }, { status: 200 });
      },
      "ledger",
      submit,
      { a: 1 },
    );
    expect(result).toEqual({ kind: "done" });
    expect(seen?.url).toBe("/api/p/ledger/entries/one");
    expect(seen?.init).toMatchObject({
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: '{"a":1}',
    });
  });

  it("treats a body that is not JSON, or a network failure, as a failure", async () => {
    expect(await submitForm(async () => new Response("oops", { status: 502 }), "ledger", submit, {})).toEqual({
      kind: "failed",
      message: null,
    });
    expect(await submitForm(async () => Promise.reject(new TypeError("offline")), "ledger", submit, {})).toEqual({
      kind: "failed",
      message: null,
    });
  });
});

describe("formReducer", () => {
  const initial = { a: "", b: false };

  it("clears a field's error when it changes, and leaves the saved or confirming state", () => {
    let state = formReducer(formStart(initial), { type: "invalid", errors: { a: "validation.required", b: "x" } });
    state = formReducer(state, { type: "change", name: "a", value: "1" });
    expect(state).toEqual({ values: { a: "1", b: false }, errors: { b: "x" }, status: "idle", message: null });
    expect(formReducer({ ...state, status: "saved" }, { type: "change", name: "a", value: "2" }).status).toBe("idle");
    expect(formReducer({ ...state, status: "confirming" }, { type: "change", name: "a", value: "2" }).status).toBe(
      "idle",
    );
    expect(formReducer({ ...state, status: "failed" }, { type: "change", name: "a", value: "2" }).status).toBe(
      "failed",
    );
  });

  it("confirms, cancels, sends, and starts blank again once saved", () => {
    const filled = { ...formStart(initial), values: { a: "1", b: true } };
    expect(formReducer(filled, { type: "confirm" }).status).toBe("confirming");
    expect(formReducer(formReducer(filled, { type: "confirm" }), { type: "cancel" }).status).toBe("idle");
    const sending = formReducer({ ...filled, errors: { a: "x" } }, { type: "send" });
    expect(sending).toMatchObject({ status: "sending", errors: {} });
    expect(formReducer(sending, { type: "result", result: { kind: "done" }, initial })).toEqual({
      ...formStart(initial),
      status: "saved",
    });
    expect(formReducer(filled, { type: "reset", initial })).toEqual(formStart(initial));
  });

  it("keeps the values on a stale row, refused fields or a failure", () => {
    const sending = { ...formStart(initial), values: { a: "1", b: true }, status: "sending" as const };
    expect(formReducer(sending, { type: "result", result: { kind: "stale" }, initial })).toMatchObject({
      values: { a: "1" },
      status: "stale",
    });
    expect(
      formReducer(sending, { type: "result", result: { kind: "fields", errors: { a: "ledger:e" } }, initial }),
    ).toMatchObject({ values: { a: "1" }, status: "idle", errors: { a: "ledger:e" } });
    expect(formReducer(sending, { type: "result", result: { kind: "failed", message: "m" }, initial })).toMatchObject({
      values: { a: "1" },
      status: "failed",
      message: "m",
    });
  });
});

describe("selectChoices", () => {
  it("takes static choices from the spec, translated, and loaded ones as user data", () => {
    const fields: FormField[] = [
      { name: "kind", label: "ledger:kind", input: "select", options: [{ value: 1, label: "ledger:one" }] },
      { name: "category", label: "ledger:category", input: "select", options: { path: "categories" } },
      { name: "other", label: "ledger:other", input: "select", options: { path: "others" } },
      { name: "note", label: "ledger:note", input: "text" },
    ];
    expect(selectChoices({ fields }, { category: [{ value: "c1", label: "Groceries" }] })).toEqual({
      choices: { kind: [1], category: ["c1"], other: [] },
      options: {
        kind: [{ value: 1, label: "ledger:one", translate: true }],
        category: [{ value: "c1", label: "Groceries", translate: false }],
        other: [],
      },
    });
  });
});

describe("formEvents", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const fields = [{ name: "amount", label: "ledger:amount", input: "money" as const, required: true }];

  function harness(
    method: "POST" | "DELETE",
    amount: string,
    answer: SubmitResult = { kind: "done" },
    confirmed = false,
  ) {
    const actions: FormAction[] = [];
    const sent: unknown[] = [];
    let refreshed = 0;
    let closed = 0;
    const events = formEvents({
      spec: { fields, submit: { method, path: "entries", label: "ledger:go" } },
      state: { ...formStart({ amount: "" }), values: { amount } },
      dispatch: (action) => actions.push(action),
      exponent: 2,
      choices: {},
      initial: () => ({ amount: "" }),
      row: { id: 4, version: 1 },
      confirmed,
      submit: async (body) => {
        sent.push(body);
        return answer;
      },
      refresh: () => {
        refreshed += 1;
      },
      close: () => {
        closed += 1;
      },
    });
    return { events, actions, sent, refreshed: () => refreshed, closed: () => closed };
  }

  it("refuses to send fields that do not parse", () => {
    const { events, actions, sent } = harness("POST", "abc");
    events.onSubmit();
    expect(actions).toEqual([{ type: "invalid", errors: { amount: "validation.format" } }]);
    expect(sent).toEqual([]);
  });

  it("sends, reports the result and refreshes the page once accepted", async () => {
    const { events, actions, sent, refreshed } = harness("POST", "3");
    events.onSubmit();
    await settle();
    expect(sent).toEqual([{ amount: 300, id: 4, version: 1 }]);
    expect(actions).toEqual([{ type: "send" }, { type: "result", result: { kind: "done" }, initial: { amount: "" } }]);
    expect(refreshed()).toBe(1);
  });

  it("closes an edit dialog once saved, and on a reload", async () => {
    const saved = harness("POST", "3");
    saved.events.onSubmit();
    await settle();
    expect(saved.closed()).toBe(1);
    const stale = harness("POST", "3");
    stale.events.onReload();
    expect(stale.closed()).toBe(1);
  });

  it("does not refresh or close when the server refuses", async () => {
    const { events, refreshed, closed } = harness("POST", "3", { kind: "stale" });
    events.onSubmit();
    await settle();
    expect(refreshed()).toBe(0);
    expect(closed()).toBe(0);
  });

  it("asks before a delete, and sends on confirmation", async () => {
    const { events, actions, sent } = harness("DELETE", "3");
    events.onSubmit();
    expect(actions).toEqual([{ type: "confirm" }]);
    events.onCancel();
    events.onConfirm();
    await settle();
    expect(actions.map((action) => action.type)).toEqual(["confirm", "cancel", "send", "result"]);
    expect(sent).toHaveLength(1);
  });

  it("sends a delete at once when a dialog asked already", async () => {
    const { events, actions, sent, closed } = harness("DELETE", "3", { kind: "done" }, true);
    events.onSubmit();
    await settle();
    expect(actions.map((action) => action.type)).toEqual(["send", "result"]);
    expect(sent).toEqual([{ amount: 300, id: 4, version: 1 }]);
    expect(closed()).toBe(1);
  });

  it("changes a field, and reloads a stale form from the start with fresh data", () => {
    const { events, actions, refreshed } = harness("POST", "3");
    events.onChange("amount", "4");
    events.onReload();
    expect(actions).toEqual([
      { type: "change", name: "amount", value: "4" },
      { type: "reset", initial: { amount: "" } },
    ]);
    expect(refreshed()).toBe(1);
  });
});
