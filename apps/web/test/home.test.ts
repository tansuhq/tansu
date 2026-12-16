import type { KpiSpec } from "@tansuhq/ui/spec";
import { describe, expect, it } from "vitest";
import type { CatalogWidget } from "../src/catalog.ts";
import {
  addFrom,
  addWidget,
  applyCommand,
  cardActions,
  defaultLayout,
  type HomeAction,
  type HomeLayout,
  homeReducer,
  homeStart,
  itemClass,
  keyCommand,
  loadHome,
  moveBy,
  moveTo,
  removeNow,
  removeWidget,
  resize,
  resolveHome,
  saveHome,
  shownLayout,
  startHome,
  storeHome,
} from "../src/home/layout.ts";

const kpi: KpiSpec = { spec: 1, type: "kpi", title: "toy:kpi", data: { path: "kpi" }, format: "number" };
const widget = (plugin: string, id: string, w = 4, h = 1): CatalogWidget => ({
  plugin,
  id,
  title: `${plugin}:widgets.${id}`,
  size: { w, h },
  spec: kpi,
});
const A = widget("toy", "a", 4, 1);
const B = widget("toy", "b", 8, 2);
const C = widget("other", "c", 12, 3);
const keys = (layout: HomeLayout) => layout.items.map((item) => `${item.plugin}/${item.widget}`);

describe("the default layout", () => {
  it("is every widget in the catalog's order at its manifest size", () => {
    expect(defaultLayout([A, B])).toEqual({
      version: 1,
      items: [
        { plugin: "toy", widget: "a", w: 4, h: 1 },
        { plugin: "toy", widget: "b", w: 8, h: 2 },
      ],
    });
  });

  it("stops at 48 widgets", () => {
    const many = Array.from({ length: 50 }, (_, i) => widget("toy", `w${i}`));
    expect(defaultLayout(many).items).toHaveLength(48);
  });
});

describe("layout operations", () => {
  const base = defaultLayout([A, B, C]);

  it("add a widget at the end, once, and not past the cap", () => {
    const layout = defaultLayout([A]);
    expect(keys(addWidget(layout, B))).toEqual(["toy/a", "toy/b"]);
    expect(addWidget(layout, A)).toBe(layout);
    const full = defaultLayout(Array.from({ length: 48 }, (_, i) => widget("toy", `w${i}`)));
    expect(addWidget(full, B)).toBe(full);
  });

  it("move a widget earlier, later or to a place, keeping the others' order", () => {
    expect(keys(moveBy(base, "other/c", -1))).toEqual(["toy/a", "other/c", "toy/b"]);
    expect(keys(moveBy(base, "toy/a", 1))).toEqual(["toy/b", "toy/a", "other/c"]);
    expect(keys(moveTo(base, "other/c", 0))).toEqual(["other/c", "toy/a", "toy/b"]);
    expect(keys(moveTo(base, "toy/a", 99))).toEqual(["toy/b", "other/c", "toy/a"]);
  });

  it("leave the layout as it is at the ends and for an unknown widget", () => {
    expect(moveBy(base, "toy/a", -1)).toBe(base);
    expect(moveBy(base, "other/c", 1)).toBe(base);
    expect(moveBy(base, "toy/zz", 1)).toBe(base);
    expect(moveTo(base, "toy/zz", 0)).toBe(base);
  });

  it("resize within 1-12 columns and 1-6 rows", () => {
    expect(resize(base, "toy/a", 2, 1).items[0]).toEqual({ plugin: "toy", widget: "a", w: 6, h: 2 });
    expect(resize(base, "other/c", 1, 0)).toBe(base);
    expect(resize(base, "toy/a", -10, -10).items[0]).toMatchObject({ w: 1, h: 1 });
    expect(resize(base, "toy/b", 0, 10).items[1]).toMatchObject({ w: 8, h: 6 });
    expect(resize(base, "toy/zz", 1, 1)).toBe(base);
  });

  it("remove a widget", () => {
    expect(keys(removeWidget(base, "toy/b"))).toEqual(["toy/a", "other/c"]);
  });
});

describe("resolveHome", () => {
  it("pairs each item with its widget and lists the widgets not on Home", () => {
    const { entries, available } = resolveHome(defaultLayout([B]), [A, B]);
    expect(entries).toEqual([{ kind: "widget", item: defaultLayout([B]).items[0], widget: B }]);
    expect(available).toEqual([A]);
  });

  it("keeps a placeholder for a widget whose plugin is gone or disabled, with the reason when known", () => {
    const layout = defaultLayout([A, C, widget("gone", "x")]);
    const disabled = [
      { plugin: "other", kind: "widget" as const, id: "c", reason: "requires rates@1" },
      { plugin: "toy", kind: "page" as const, id: "p", reason: "unrelated" },
    ];
    const { entries } = resolveHome(layout, [A], disabled);
    expect(entries.map((entry) => [entry.kind, entry.kind === "missing" ? entry.reason : null])).toEqual([
      ["widget", null],
      ["missing", "requires rates@1"],
      ["missing", undefined],
    ]);
    // A plugin disabled as a whole names its reason for every widget of it.
    const whole = resolveHome(defaultLayout([C]), [], [{ plugin: "other", kind: "page", id: "p", reason: "off" }]);
    expect(whole.entries[0]).toMatchObject({ kind: "missing", reason: "off" });
  });
});

describe("keyCommand", () => {
  it("moves with the arrows, resizes with Shift, removes with Delete", () => {
    expect(keyCommand("ArrowLeft", false)).toEqual({ move: -1 });
    expect(keyCommand("ArrowUp", false)).toEqual({ move: -1 });
    expect(keyCommand("ArrowRight", false)).toEqual({ move: 1 });
    expect(keyCommand("ArrowDown", false)).toEqual({ move: 1 });
    expect(keyCommand("ArrowLeft", true)).toEqual({ dw: -1, dh: 0 });
    expect(keyCommand("ArrowRight", true)).toEqual({ dw: 1, dh: 0 });
    expect(keyCommand("ArrowUp", true)).toEqual({ dw: 0, dh: -1 });
    expect(keyCommand("ArrowDown", true)).toEqual({ dw: 0, dh: 1 });
    expect(keyCommand("Delete", false)).toEqual({ remove: true });
    expect(keyCommand("Backspace", true)).toEqual({ remove: true });
    expect(keyCommand("a", false)).toBeNull();
    expect(keyCommand("Enter", true)).toBeNull();
  });
});

describe("itemClass", () => {
  it("stacks on small screens and takes its width and height from md up", () => {
    expect(itemClass({ plugin: "toy", widget: "a", w: 4, h: 2 })).toBe("col-span-12 md:col-span-4 md:row-span-2");
    expect(itemClass({ plugin: "toy", widget: "a", w: 12, h: 6 })).toBe("col-span-12 md:col-span-12 md:row-span-6");
  });
});

describe("homeReducer", () => {
  const layout = defaultLayout([A, B]);

  it("loads, arranges a draft, and saves it", () => {
    let state = homeReducer(homeStart, { type: "loaded", layout: null });
    expect(shownLayout(state, [A])).toEqual(defaultLayout([A]));
    state = homeReducer(state, { type: "arrange", current: layout });
    const moved = moveBy(layout, "toy/b", -1);
    const said = { key: "home.said.moved", values: { widget: "B", position: 1, count: 2 } };
    state = homeReducer(state, { type: "change", layout: moved, said });
    expect(state.said).toEqual(said);
    expect(shownLayout(state, [A, B])).toBe(moved);
    state = homeReducer(state, { type: "save" });
    expect(state.saving).toBe(true);
    // No changes while saving.
    expect(homeReducer(state, { type: "change", layout })).toBe(state);
    expect(homeReducer(state, { type: "cancel" })).toBe(state);
    state = homeReducer(state, { type: "saved", layout: moved });
    expect(state).toEqual({ saved: moved, draft: null, saving: false });
  });

  it("keeps the draft and says why when a save fails, and drops it on cancel", () => {
    let state = homeReducer({ ...homeStart, saved: layout }, { type: "arrange", current: layout });
    state = homeReducer(state, { type: "save" });
    state = homeReducer(state, { type: "failed", message: "offline" });
    expect(state).toMatchObject({ saving: false, error: "offline", draft: layout });
    state = homeReducer(state, { type: "cancel" });
    expect(state.draft).toBeNull();
    expect(shownLayout(state, [])).toBe(layout);
  });

  it("ignores a change that changes nothing, or comes outside arranging, and a save with no draft", () => {
    const arranging = homeReducer({ ...homeStart, saved: layout }, { type: "arrange", current: layout });
    expect(homeReducer(arranging, { type: "change", layout: { ...layout } })).toBe(arranging);
    const idle = { ...homeStart, saved: layout };
    expect(homeReducer(idle, { type: "change", layout: moveBy(layout, "toy/b", -1) })).toBe(idle);
    expect(homeReducer(idle, { type: "save" })).toBe(idle);
  });
});

describe("loading and saving", () => {
  const layout = defaultLayout([A]);

  it("reads the saved layout, or null when there is none or it cannot be read", async () => {
    const urls: string[] = [];
    const found = await loadHome(async (url) => {
      urls.push(url);
      return Response.json({ value: layout });
    });
    expect(found).toEqual(layout);
    expect(urls).toEqual(["/api/_tansu/me/preferences/home"]);
    expect(await loadHome(async () => Response.json({ value: null }))).toBeNull();
    expect(await loadHome(async () => new Response("", { status: 500 }))).toBeNull();
    expect(
      await loadHome(async () => {
        throw new Error("offline");
      }),
    ).toBeNull();
  });

  it("puts the layout and reports the server's message on failure", async () => {
    let sent: RequestInit | undefined;
    expect(
      await saveHome(async (_, init) => {
        sent = init;
        return Response.json({ value: layout });
      }, layout),
    ).toEqual({ ok: true });
    expect(sent?.method).toBe("PUT");
    expect(JSON.parse(String(sent?.body))).toEqual({ value: layout });
    expect(
      await saveHome(
        async () => Response.json({ error: { code: "invalid_input", message: "items.1: twice" } }, { status: 400 }),
        layout,
      ),
    ).toEqual({ ok: false, message: "items.1: twice" });
    expect(await saveHome(async () => new Response("nope", { status: 502 }), layout)).toEqual({
      ok: false,
      message: "home: 502",
    });
    expect(
      await saveHome(async () => {
        throw new Error("offline");
      }, layout),
    ).toEqual({ ok: false, message: "offline" });
  });
});

describe("applyCommand", () => {
  const base = defaultLayout([A, B, C]);

  it("moves, resizes and removes, saying what it did", () => {
    expect(applyCommand(base, "other/c", "Gamma", { move: -1 })).toEqual({
      layout: moveBy(base, "other/c", -1),
      said: { key: "home.said.moved", values: { widget: "Gamma", position: 2, count: 3 } },
    });
    expect(applyCommand(base, "toy/b", "Beta", { to: 0 }).said.values).toEqual({
      widget: "Beta",
      position: 1,
      count: 3,
    });
    expect(applyCommand(base, "toy/a", "Alpha", { dw: 1, dh: 1 })).toEqual({
      layout: resize(base, "toy/a", 1, 1),
      said: { key: "home.said.resized", values: { widget: "Alpha", w: 5, h: 2 } },
    });
    expect(applyCommand(base, "toy/a", "Alpha", { remove: true })).toEqual({
      layout: removeWidget(base, "toy/a"),
      said: { key: "home.said.removed", values: { widget: "Alpha" } },
    });
  });

  it("says nothing false about a widget that is not there", () => {
    expect(applyCommand(base, "toy/zz", "Z", { dw: 1, dh: 0 }).said.values).toEqual({ widget: "Z", w: 0, h: 0 });
    expect(applyCommand(base, "toy/zz", "Z", { move: 1 }).layout).toBe(base);
  });
});

describe("the page's effects", () => {
  const layout = defaultLayout([A, B]);

  it("loads once and drops an answer that comes after leaving", async () => {
    const actions: HomeAction[] = [];
    startHome(
      async () => Response.json({ value: layout }),
      (action) => actions.push(action),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(actions).toEqual([{ type: "loaded", layout }]);
    const late: HomeAction[] = [];
    const stop = startHome(
      async () => Response.json({ value: layout }),
      (action) => late.push(action),
    );
    stop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(late).toEqual([]);
  });

  it("saves through the reducer, and removes a placeholder at once", async () => {
    const actions: HomeAction[] = [];
    await storeHome(
      async () => Response.json({}),
      (action) => actions.push(action),
      layout,
    );
    expect(actions).toEqual([{ type: "save" }, { type: "saved", layout }]);
    const removed: HomeAction[] = [];
    await removeNow(
      async () => new Response("", { status: 500 }),
      (action) => removed.push(action),
      layout,
      "toy/a",
    );
    const next = removeWidget(layout, "toy/a");
    expect(removed).toEqual([
      { type: "arrange", current: next },
      { type: "save" },
      { type: "failed", message: "home: 500" },
    ]);
  });
});

describe("cardActions", () => {
  const base = defaultLayout([A, B, C]);
  const card = () => {
    const calls: { layout: HomeLayout; said: unknown }[] = [];
    const focused: string[] = [];
    const actions = cardActions({
      layout: base,
      key: "toy/b",
      title: "Beta",
      index: 1,
      change: (layout, said) => calls.push({ layout, said }),
      focus: (key) => focused.push(key),
    });
    return { actions, calls, focused };
  };

  it("moves with a key and keeps the focus on the card, resizes without refocusing", () => {
    const { actions, calls, focused } = card();
    expect(actions.key("ArrowUp", false)).toBe(true);
    expect(keys(calls[0]?.layout as HomeLayout)).toEqual(["toy/b", "toy/a", "other/c"]);
    expect(focused).toEqual(["toy/b"]);
    expect(actions.key("ArrowRight", true)).toBe(true);
    expect(calls[1]?.layout.items[1]).toMatchObject({ w: 9 });
    expect(focused).toEqual(["toy/b"]);
    expect(actions.key("x", false)).toBe(false);
    expect(calls).toHaveLength(2);
  });

  it("drops another card onto this one's place, ignoring itself and foreign drags", () => {
    const { actions, calls, focused } = card();
    actions.drop("other/c");
    expect(keys(calls[0]?.layout as HomeLayout)).toEqual(["toy/a", "other/c", "toy/b"]);
    expect(focused).toEqual(["other/c"]);
    actions.drop("toy/b");
    actions.drop("");
    expect(calls).toHaveLength(1);
  });

  it("acts for a button, removing without refocusing", () => {
    const { actions, calls, focused } = card();
    actions.act({ remove: true });
    expect(keys(calls[0]?.layout as HomeLayout)).toEqual(["toy/a", "other/c"]);
    expect(focused).toEqual([]);
  });
});

describe("addFrom", () => {
  it("adds the chosen widget, or nothing for the placeholder", () => {
    const layout = defaultLayout([A]);
    expect(addFrom(layout, [B], "toy/b", (w) => w.id.toUpperCase())).toEqual({
      layout: addWidget(layout, B),
      said: { key: "home.said.added", values: { widget: "B" } },
    });
    expect(addFrom(layout, [B], "", () => "")).toBeNull();
  });
});
