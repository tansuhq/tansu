import type { ConfigSchema } from "@tansuhq/sdk";
import { describe, expect, it } from "vitest";
import {
  configUrl,
  formEvents,
  loadSettings,
  removedFields,
  type SettingsAction,
  type SettingsState,
  saveSettings,
  settingsReducer,
  startSettings,
  submitSettings,
} from "../src/settings/client.ts";

const schema: ConfigSchema = {
  type: "object",
  properties: { target: { type: "integer", "x-tansu-widget": "money" }, on: { type: "boolean" } },
};

describe("loadSettings and saveSettings", () => {
  it("read the schema and values", async () => {
    const calls: string[] = [];
    const loaded = await loadSettings(async (url) => {
      calls.push(url);
      return Response.json({ schema, config: { target: 100 } });
    }, "a b");
    expect(calls).toEqual(["/api/_tansu/plugins/a%20b/config"]);
    expect(loaded).toEqual({ ok: true, schema, config: { target: 100 }, secrets: {}, review: {} });
    expect(await loadSettings(async () => Response.json({ schema }), "x")).toEqual({
      ok: true,
      schema,
      config: {},
      secrets: {},
      review: {},
    });
  });

  it("pass a refusal's message on", async () => {
    const refused = async () =>
      Response.json({ error: { code: "invalid_schema", message: "f: bad" } }, { status: 409 });
    expect(await loadSettings(refused, "x")).toEqual({ ok: false, message: "f: bad" });
    expect(await loadSettings(async () => new Response("oops", { status: 500 }), "x")).toEqual({
      ok: false,
      message: "settings: 500",
    });
  });

  it("PUT the configuration and read field errors back", async () => {
    let sent: RequestInit | undefined;
    const ok = await saveSettings(
      async (_url, init) => {
        sent = init;
        return Response.json({ config: { target: 1 } });
      },
      "x",
      { target: 1 },
    );
    expect(sent?.method).toBe("PUT");
    expect(sent?.body).toBe('{"target":1}');
    expect(ok).toEqual({ ok: true, config: { target: 1 }, secrets: {}, review: {} });
    expect(await saveSettings(async () => new Response(null, { status: 200 }), "x", { on: true })).toEqual({
      ok: true,
      config: { on: true },
      secrets: {},
      review: {},
    });
    const invalid = async () =>
      Response.json({ error: { code: "validation", fields: { target: "validation.required" } } }, { status: 422 });
    expect(await saveSettings(invalid, "x", {})).toEqual({ ok: false, fields: { target: "validation.required" } });
    const forbidden = async () => Response.json({ error: { message: "admins only" } }, { status: 403 });
    expect(await saveSettings(forbidden, "x", {})).toEqual({ ok: false, message: "admins only" });
    expect(await saveSettings(async () => new Response(null, { status: 502 }), "x", {})).toEqual({
      ok: false,
      message: "settings: 502",
    });
    expect(configUrl("x")).toBe("/api/_tansu/plugins/x/config");
  });
});

describe("settingsReducer", () => {
  const loaded = settingsReducer(
    { phase: "loading" },
    { type: "loaded", result: { ok: true, schema, config: { target: 250 }, secrets: {}, review: {} }, exponent: 2 },
  );

  it("goes from loading to editing, or to failed", () => {
    expect(loaded).toEqual({
      phase: "editing",
      schema,
      values: { target: "2.5", on: false },
      secrets: {},
      review: {},
      errors: {},
    });
    expect(
      settingsReducer({ phase: "loading" }, { type: "loaded", result: { ok: false, message: "no" }, exponent: 2 }),
    ).toEqual({
      phase: "failed",
      message: "no",
    });
  });

  it("edits, clearing that field's error, and ignores edits before loading", () => {
    const withError = { ...loaded, errors: { target: "validation.required", on: "x" } } as SettingsState;
    expect(settingsReducer(withError, { type: "change", path: "target", value: "3" })).toMatchObject({
      values: { target: "3" },
      errors: { on: "x" },
    });
    const loading: SettingsState = { phase: "loading" };
    expect(settingsReducer(loading, { type: "change", path: "target", value: "3" })).toBe(loading);
  });

  it("saves, then shows the stored values, field errors or a message", () => {
    const saving = settingsReducer(loaded, { type: "submit" });
    expect(saving.phase).toBe("saving");
    expect(settingsReducer(saving, { type: "submit" })).toBe(saving);
    expect(
      settingsReducer(saving, {
        type: "saved",
        result: { ok: true, config: { target: 300 }, secrets: {}, review: {} },
        exponent: 2,
      }),
    ).toMatchObject({
      phase: "saved",
      values: { target: "3" },
    });
    expect(
      settingsReducer(saving, {
        type: "saved",
        result: { ok: false, fields: { target: "validation.type" } },
        exponent: 2,
      }),
    ).toMatchObject({
      phase: "editing",
      errors: { target: "validation.type" },
    });
    expect(
      settingsReducer(saving, { type: "saved", result: { ok: false, message: "down" }, exponent: 2 }),
    ).toMatchObject({
      phase: "editing",
      message: "down",
    });
    expect(settingsReducer(saving, { type: "invalid", fields: { target: "validation.type" } })).toMatchObject({
      phase: "editing",
      errors: { target: "validation.type" },
    });
    expect(settingsReducer(loaded, { type: "invalid", fields: {} })).toBe(loaded);
    expect(
      settingsReducer(loaded, {
        type: "saved",
        result: { ok: true, config: {}, secrets: {}, review: {} },
        exponent: 2,
      }),
    ).toBe(loaded);
  });
});

describe("settings an upgrade made invalid", () => {
  it("are read from the server, shown as field errors, and replaced by what a save reports", async () => {
    const body = {
      schema,
      config: {},
      secrets: {},
      invalid: { target: "validation.type", gone: "validation.unknown" },
    };
    const result = await loadSettings(async () => Response.json(body), "x");
    expect(result).toMatchObject({ ok: true, review: body.invalid });
    const loaded = settingsReducer({ phase: "loading" }, { type: "loaded", result, exponent: 2 });
    expect(loaded).toMatchObject({ review: body.invalid, errors: body.invalid });
    expect(removedFields(schema, body.invalid)).toEqual(["gone"]);
    const saved = settingsReducer(settingsReducer(loaded, { type: "submit" }), {
      type: "saved",
      result: await saveSettings(
        async () => Response.json({ config: { target: 1 }, secrets: {}, invalid: {} }),
        "x",
        {},
      ),
      exponent: 2,
    });
    expect(saved).toMatchObject({ phase: "saved", review: {}, errors: {} });
  });
});

describe("submitSettings", () => {
  const saving = (values: Record<string, string | boolean>): SettingsState => ({
    phase: "saving",
    schema,
    values,
    secrets: {},
    review: {},
    errors: {},
  });

  it("converts and saves, reporting the result", async () => {
    const actions: SettingsAction[] = [];
    await submitSettings(
      async () => Response.json({ config: { target: 150, on: true } }),
      "x",
      saving({ target: "1.5", on: true }),
      2,
      (a) => actions.push(a),
    );
    expect(actions).toEqual([
      { type: "saved", result: { ok: true, config: { target: 150, on: true }, secrets: {}, review: {} }, exponent: 2 },
    ]);
  });

  it("stops at a field that does not parse, and turns a network failure into a message", async () => {
    const actions: SettingsAction[] = [];
    const never = async () => {
      throw new Error("offline");
    };
    await submitSettings(never, "x", saving({ target: "lots" }), 2, (a) => actions.push(a));
    await submitSettings(never, "x", saving({ target: "1" }), 2, (a) => actions.push(a));
    await submitSettings(never, "x", { phase: "loading" }, 2, (a) => actions.push(a));
    expect(actions).toEqual([
      { type: "invalid", fields: { target: "validation.type" } },
      { type: "saved", result: { ok: false, message: "offline" }, exponent: 2 },
    ]);
  });
});

describe("startSettings and formEvents", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("load and report, or report a network failure, unless cancelled", async () => {
    const actions: SettingsAction[] = [];
    startSettings(
      async () => Response.json({ schema, config: {} }),
      "x",
      2,
      (a) => actions.push(a),
    );
    startSettings(
      async () => Promise.reject(new Error("offline")),
      "x",
      2,
      (a) => actions.push(a),
    );
    startSettings(
      async () => Response.json({ schema }),
      "x",
      2,
      (a) => actions.push(a),
    )();
    startSettings(
      async () => Promise.reject(new Error("x")),
      "x",
      2,
      (a) => actions.push(a),
    )();
    await settle();
    await settle();
    expect(actions).toHaveLength(2);
    expect(actions).toEqual(
      expect.arrayContaining([
        { type: "loaded", result: { ok: true, schema, config: {}, secrets: {}, review: {} }, exponent: 2 },
        { type: "loaded", result: { ok: false, message: "offline" }, exponent: 2 },
      ]),
    );
  });

  it("turn field changes and the submit into actions", () => {
    const actions: SettingsAction[] = [];
    const events = formEvents((a) => actions.push(a));
    let prevented = false;
    events.onChange("target", "5");
    events.onSubmit({ preventDefault: () => (prevented = true) });
    expect(prevented).toBe(true);
    expect(actions).toEqual([{ type: "change", path: "target", value: "5" }, { type: "submit" }]);
  });
});
