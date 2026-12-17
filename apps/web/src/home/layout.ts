import { type HomeItem, type HomeLayout, MAX_HOME_WIDGETS } from "@tansuhq/ui/spec";
import type { Catalog, CatalogWidget } from "../catalog.ts";

// Home's layout (M2-17, docs/ui/declarative-spec.md, Home): the widgets a
// user chose, in reading order, each with a width of 12 columns and a height
// in rows. Pure functions: the page wires them to buttons, keys and drops.

export type { HomeItem, HomeLayout };

export const keyOf = (item: { plugin: string; widget?: string; id?: string }) =>
  `${item.plugin}/${item.widget ?? item.id}`;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** With nothing saved: every widget, in the catalog's order, at its manifest size. */
export function defaultLayout(widgets: readonly CatalogWidget[]): HomeLayout {
  return {
    version: 1,
    items: widgets
      .slice(0, MAX_HOME_WIDGETS)
      .map((widget) => ({ plugin: widget.plugin, widget: widget.id, w: widget.size.w, h: widget.size.h })),
  };
}

export type HomeEntry =
  | { kind: "widget"; item: HomeItem; widget: CatalogWidget }
  /** In the layout but not in the catalog: its plugin is gone, disabled, or no longer ships it. */
  | { kind: "missing"; item: HomeItem; reason?: string };

/** What Home shows, in order, and the widgets the user could still add. */
export function resolveHome(
  layout: HomeLayout,
  widgets: readonly CatalogWidget[],
  disabled: Catalog["disabled"] = [],
): { entries: HomeEntry[]; available: CatalogWidget[] } {
  const byKey = new Map(widgets.map((widget) => [keyOf(widget), widget]));
  const entries = layout.items.map((item): HomeEntry => {
    const widget = byKey.get(keyOf(item));
    if (widget) return { kind: "widget", item, widget };
    const off =
      disabled.find((entry) => entry.plugin === item.plugin && entry.kind === "widget" && entry.id === item.widget) ??
      disabled.find((entry) => entry.plugin === item.plugin);
    return off ? { kind: "missing", item, reason: off.reason } : { kind: "missing", item };
  });
  const shown = new Set(layout.items.map(keyOf));
  return { entries, available: widgets.filter((widget) => !shown.has(keyOf(widget))) };
}

export function addWidget(layout: HomeLayout, widget: CatalogWidget): HomeLayout {
  if (layout.items.length >= MAX_HOME_WIDGETS || layout.items.some((item) => keyOf(item) === keyOf(widget)))
    return layout;
  const item = { plugin: widget.plugin, widget: widget.id, w: widget.size.w, h: widget.size.h };
  return { ...layout, items: [...layout.items, item] };
}

export function removeWidget(layout: HomeLayout, key: string): HomeLayout {
  return { ...layout, items: layout.items.filter((item) => keyOf(item) !== key) };
}

/** Moves a widget to `index` (clamped), the others keeping their order. */
export function moveTo(layout: HomeLayout, key: string, index: number): HomeLayout {
  const from = layout.items.findIndex((item) => keyOf(item) === key);
  if (from < 0) return layout;
  const to = clamp(index, 0, layout.items.length - 1);
  if (to === from) return layout;
  const items = layout.items.filter((_, at) => at !== from);
  items.splice(to, 0, layout.items[from] as HomeItem);
  return { ...layout, items };
}

/** One place earlier (-1) or later (+1) in reading order. */
export function moveBy(layout: HomeLayout, key: string, delta: -1 | 1): HomeLayout {
  const from = layout.items.findIndex((item) => keyOf(item) === key);
  return from < 0 ? layout : moveTo(layout, key, from + delta);
}

export const MIN_WIDTH = 1;
export const MAX_WIDTH = 12;
export const MIN_HEIGHT = 1;
export const MAX_HEIGHT = 6;

/** Grows or shrinks a widget by columns and rows, within 1-12 and 1-6. */
export function resize(layout: HomeLayout, key: string, dw: number, dh: number): HomeLayout {
  let changed = false;
  const items = layout.items.map((item) => {
    if (keyOf(item) !== key) return item;
    const w = clamp(item.w + dw, MIN_WIDTH, MAX_WIDTH);
    const h = clamp(item.h + dh, MIN_HEIGHT, MAX_HEIGHT);
    changed = w !== item.w || h !== item.h;
    return { ...item, w, h };
  });
  return changed ? { ...layout, items } : layout;
}

/** The keyboard on a focused widget while arranging: arrows move, Shift+arrows resize. */
export function keyCommand(
  key: string,
  shift: boolean,
): { move: -1 | 1 } | { dw: number; dh: number } | { remove: true } | null {
  if (key === "Delete" || key === "Backspace") return { remove: true };
  if (shift) {
    if (key === "ArrowLeft") return { dw: -1, dh: 0 };
    if (key === "ArrowRight") return { dw: 1, dh: 0 };
    if (key === "ArrowUp") return { dw: 0, dh: -1 };
    if (key === "ArrowDown") return { dw: 0, dh: 1 };
    return null;
  }
  if (key === "ArrowLeft" || key === "ArrowUp") return { move: -1 };
  if (key === "ArrowRight" || key === "ArrowDown") return { move: 1 };
  return null;
}

export type Command = { move: -1 | 1 } | { to: number } | { dw: number; dh: number } | { remove: true };
export type Said = { key: string; values: Record<string, string | number> };

/** One arranging step on `key`, and what the live region says about it. */
export function applyCommand(
  layout: HomeLayout,
  key: string,
  title: string,
  command: Command,
): { layout: HomeLayout; said: Said } {
  if ("remove" in command)
    return { layout: removeWidget(layout, key), said: { key: "home.said.removed", values: { widget: title } } };
  if ("dw" in command) {
    const next = resize(layout, key, command.dw, command.dh);
    const item = next.items.find((candidate) => keyOf(candidate) === key);
    return {
      layout: next,
      said: { key: "home.said.resized", values: { widget: title, w: item?.w ?? 0, h: item?.h ?? 0 } },
    };
  }
  const from = layout.items.findIndex((item) => keyOf(item) === key);
  const next = moveTo(layout, key, "to" in command ? command.to : from + command.move);
  const position = next.items.findIndex((item) => keyOf(item) === key) + 1;
  return {
    layout: next,
    said: { key: "home.said.moved", values: { widget: title, position, count: next.items.length } },
  };
}

/** The add select's choice as a step, or null for the placeholder option. */
export function addFrom(
  layout: HomeLayout,
  available: readonly CatalogWidget[],
  value: string,
  titleOf: (widget: CatalogWidget) => string,
): { layout: HomeLayout; said: Said } | null {
  const widget = available.find((candidate) => keyOf(candidate) === value);
  if (!widget) return null;
  return { layout: addWidget(layout, widget), said: { key: "home.said.added", values: { widget: titleOf(widget) } } };
}

/** What a card does with a button, a key or a drop while arranging. */
export function cardActions(card: {
  layout: HomeLayout;
  key: string;
  title: string;
  index: number;
  change: (layout: HomeLayout, said: Said) => void;
  /** Called after a move: reordering can move the focused node, which drops focus. */
  focus: (key: string) => void;
}) {
  const act = (command: Command, on = card.key, name = card.title) => {
    const next = applyCommand(card.layout, on, name, command);
    card.change(next.layout, next.said);
    if ("move" in command || "to" in command) card.focus(on);
  };
  return {
    act,
    /** True when the key did something, so the page should not scroll. */
    key: (key: string, shift: boolean) => {
      const command = keyCommand(key, shift);
      if (command) act(command);
      return command !== null;
    },
    drop: (dragged: string) => {
      if (dragged && dragged !== card.key) act({ to: card.index }, dragged, dragged);
    },
  };
}

const same = (a: HomeLayout, b: HomeLayout) => JSON.stringify(a.items) === JSON.stringify(b.items);

export type HomeState = {
  /** null until the saved layout arrives (or fails to). */
  saved: HomeLayout | null | undefined;
  /** The layout being arranged, or null outside arranging. */
  draft: HomeLayout | null;
  saving: boolean;
  error?: string | undefined;
  /** For the live region: what the last change did, as an i18n key and its values. */
  said?: Said | undefined;
};

export type HomeAction =
  | { type: "loaded"; layout: HomeLayout | null }
  | { type: "arrange"; current: HomeLayout }
  | { type: "change"; layout: HomeLayout; said?: HomeState["said"] }
  | { type: "cancel" }
  | { type: "save" }
  | { type: "saved"; layout: HomeLayout }
  | { type: "failed"; message: string };

export const homeStart: HomeState = { saved: undefined, draft: null, saving: false };

export function homeReducer(state: HomeState, action: HomeAction): HomeState {
  switch (action.type) {
    case "loaded":
      return { ...state, saved: action.layout };
    case "arrange":
      return { ...state, draft: action.current, error: undefined, said: undefined };
    case "change":
      if (!state.draft || state.saving || same(state.draft, action.layout)) return state;
      return { ...state, draft: action.layout, said: action.said };
    case "cancel":
      return state.saving ? state : { ...state, draft: null, error: undefined, said: undefined };
    case "save":
      return state.draft ? { ...state, saving: true, error: undefined } : state;
    case "saved":
      return { saved: action.layout, draft: null, saving: false };
    case "failed":
      return { ...state, saving: false, error: action.message };
  }
}

/** The layout on screen: the draft while arranging, else the saved one, else the default. */
export function shownLayout(state: HomeState, widgets: readonly CatalogWidget[]): HomeLayout {
  return state.draft ?? state.saved ?? defaultLayout(widgets);
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export const HOME_URL = "/api/_tansu/me/preferences/home";

/** The saved layout, or null with nothing saved or when it cannot be read (Home then shows the default). */
export async function loadHome(fetch: Fetch): Promise<HomeLayout | null> {
  try {
    const response = await fetch(HOME_URL, { credentials: "same-origin", headers: { accept: "application/json" } });
    if (!response.ok) return null;
    const body = (await response.json()) as { value?: HomeLayout | null };
    return body.value ?? null;
  } catch {
    return null;
  }
}

export async function saveHome(
  fetch: Fetch,
  layout: HomeLayout,
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const response = await fetch(HOME_URL, {
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ value: layout }),
    });
    if (response.ok) return { ok: true };
    const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    return { ok: false, message: body.error?.message ?? `home: ${response.status}` };
  } catch (error) {
    return { ok: false, message: (error as Error).message };
  }
}

/** The grid classes for an item: stacked on small screens, its width and height from md up. */
const MD_COL = [
  "",
  "md:col-span-1",
  "md:col-span-2",
  "md:col-span-3",
  "md:col-span-4",
  "md:col-span-5",
  "md:col-span-6",
  "md:col-span-7",
  "md:col-span-8",
  "md:col-span-9",
  "md:col-span-10",
  "md:col-span-11",
  "md:col-span-12",
];
const MD_ROW = [
  "",
  "md:row-span-1",
  "md:row-span-2",
  "md:row-span-3",
  "md:row-span-4",
  "md:row-span-5",
  "md:row-span-6",
];

export const HOME_GRID = "grid grid-cols-12 gap-grid md:auto-rows-[minmax(8rem,auto)]";

export function itemClass(item: HomeItem): string {
  return ["col-span-12", MD_COL[item.w], MD_ROW[item.h]].filter(Boolean).join(" ");
}

type Dispatch = (action: HomeAction) => void;

/** Reads the saved layout once; the returned function stops a late answer from landing. */
export function startHome(fetch: Fetch, dispatch: Dispatch): () => void {
  let live = true;
  loadHome(fetch).then((layout) => {
    if (live) dispatch({ type: "loaded", layout });
  });
  return () => {
    live = false;
  };
}

/** Saves a layout through the reducer: saving, then saved or failed. */
export async function storeHome(fetch: Fetch, dispatch: Dispatch, layout: HomeLayout): Promise<void> {
  dispatch({ type: "save" });
  const result = await saveHome(fetch, layout);
  dispatch(result.ok ? { type: "saved", layout } : { type: "failed", message: result.message });
}

/** Outside arranging: takes a placeholder off Home and saves at once. */
export function removeNow(fetch: Fetch, dispatch: Dispatch, layout: HomeLayout, key: string): Promise<void> {
  const next = removeWidget(layout, key);
  dispatch({ type: "arrange", current: next });
  return storeHome(fetch, dispatch, next);
}
