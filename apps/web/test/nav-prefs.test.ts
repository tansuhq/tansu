import type { NavPrefs } from "@tansuhq/ui/spec";
import { describe, expect, it } from "vitest";
import {
  arrangeNav,
  buildNav,
  mergeOrder,
  moveNav,
  type NavEntry,
  type NavNode,
  navKey,
  toggleNav,
} from "../src/nav.ts";
import { createNavPrefs, NAV_URL } from "../src/nav-prefs.ts";

const entry = (plugin: string, page: string, weight: number, group?: string): NavEntry => ({
  plugin,
  page,
  title: `${plugin}/${page}`,
  icon: "target",
  weight,
  ...(group ? { group } : {}),
});
const t = (key: string) => key;
const tree = (entries: NavEntry[]) => buildNav(entries, t, "en");
const keys = (nodes: readonly NavNode[]): string[] =>
  nodes.flatMap((node) =>
    node.kind === "group" ? [`${navKey(node)}[${keys(node.items).join(",")}]`] : [navKey(node)],
  );
const prefs = (order: string[], hidden: string[] = []): NavPrefs => ({ version: 1, order, hidden });

// goals, then the Budget group (month, year), then notes.
const BASE = [
  entry("goals", "goals", 10),
  entry("budget", "month", 20, "budget"),
  entry("budget", "year", 30, "budget"),
  entry("notes", "notes", 40),
];

describe("mergeOrder", () => {
  const id = (value: string) => value;
  it("follows the saved order and puts each new key after its default predecessor", () => {
    expect(mergeOrder(["a", "b", "c", "d"], id, ["c", "a"])).toEqual(["c", "d", "a", "b"]);
    expect(mergeOrder(["a", "b", "c"], id, ["c", "b", "a"])).toEqual(["c", "b", "a"]);
    expect(mergeOrder(["x", "a", "b"], id, ["b", "a"])).toEqual(["x", "b", "a"]);
    expect(mergeOrder(["a", "x", "y", "b"], id, ["b", "a"])).toEqual(["b", "a", "x", "y"]);
    expect(mergeOrder(["a", "b"], id, [])).toEqual(["a", "b"]);
  });
});

describe("arrangeNav", () => {
  it("is the default tree without preferences", () => {
    const nodes = tree(BASE);
    expect(arrangeNav(nodes, null)).toEqual({ shown: nodes, all: nodes });
  });

  it("reorders the top level and inside groups, and hides entries and groups", () => {
    const nodes = tree(BASE);
    const saved = prefs(["notes/notes", "group:budget", "budget/year", "budget/month", "goals/goals"]);
    expect(keys(arrangeNav(nodes, saved).shown)).toEqual([
      "notes/notes",
      "group:budget[budget/year,budget/month]",
      "goals/goals",
    ]);
    const hidden = arrangeNav(nodes, prefs(saved.order, ["budget/month", "goals/goals"]));
    expect(keys(hidden.shown)).toEqual(["notes/notes", "group:budget[budget/year]"]);
    expect(keys(hidden.all)).toEqual(keys(arrangeNav(nodes, saved).all));
    expect(keys(arrangeNav(nodes, prefs([], ["group:budget"])).shown)).toEqual(["goals/goals", "notes/notes"]);
    // A group whose entries are all hidden goes too.
    expect(keys(arrangeNav(nodes, prefs([], ["budget/month", "budget/year"])).shown)).toEqual([
      "goals/goals",
      "notes/notes",
    ]);
  });

  it("keeps a saved order when entries are added, removed or regrouped", () => {
    const saved = prefs(["notes/notes", "goals/goals", "group:budget", "budget/year", "budget/month"]);
    // Added: a new plugin's entry lands after the entry it follows by default.
    const added = tree([...BASE, entry("trips", "trips", 15)]);
    expect(keys(arrangeNav(added, saved).shown)).toEqual([
      "notes/notes",
      "goals/goals",
      "trips/trips",
      "group:budget[budget/year,budget/month]",
    ]);
    // Removed: the rest keep their order.
    const removed = tree(BASE.filter((e) => e.plugin !== "goals"));
    expect(keys(arrangeNav(removed, saved).shown)).toEqual(["notes/notes", "group:budget[budget/year,budget/month]"]);
    // Regrouped: budget/year leaves the group (a one-entry group is a direct item), keeping its saved rank.
    const regrouped = tree([
      entry("goals", "goals", 10),
      entry("budget", "month", 20),
      entry("budget", "year", 30),
      entry("notes", "notes", 40),
    ]);
    expect(keys(arrangeNav(regrouped, saved).shown)).toEqual([
      "notes/notes",
      "goals/goals",
      "budget/year",
      "budget/month",
    ]);
  });
});

describe("moveNav and toggleNav", () => {
  const nodes = tree(BASE);

  it("move a node inside its container, keeping keys that are gone", () => {
    const start = prefs(["gone/page", "goals/goals"]);
    const all = arrangeNav(nodes, start).all;
    const moved = moveNav(all, start, "notes/notes", -1);
    expect(keys(arrangeNav(nodes, moved).all)).toEqual([
      "goals/goals",
      "notes/notes",
      "group:budget[budget/month,budget/year]",
    ]);
    expect(moved.order).toContain("gone/page");
    expect(moved.order.indexOf("gone/page")).toBeLessThan(moved.order.indexOf("goals/goals"));
    const inGroup = moveNav(arrangeNav(nodes, null).all, null, "budget/year", -1);
    expect(keys(arrangeNav(nodes, inGroup).all)).toEqual([
      "goals/goals",
      "group:budget[budget/year,budget/month]",
      "notes/notes",
    ]);
    expect(moveNav(arrangeNav(nodes, null).all, null, "goals/goals", -1).order).toEqual([
      "goals/goals",
      "group:budget",
      "budget/month",
      "budget/year",
      "notes/notes",
    ]);
    expect(moveNav(arrangeNav(nodes, null).all, null, "nobody/here", 1).hidden).toEqual([]);
  });

  it("forget the oldest gone keys past the cap", () => {
    const gone = Array.from({ length: 499 }, (_, i) => `gone/p${i}`);
    const moved = moveNav(arrangeNav(nodes, null).all, prefs(gone), "notes/notes", -1);
    expect(moved.order).toHaveLength(500);
    expect(moved.order).not.toContain("gone/p0");
    expect(moved.order).toContain("notes/notes");
  });

  it("toggle hiding, starting from the default order", () => {
    const all = arrangeNav(nodes, null).all;
    const hidden = toggleNav(null, all, "notes/notes");
    expect(hidden).toEqual(
      prefs(["goals/goals", "group:budget", "budget/month", "budget/year", "notes/notes"], ["notes/notes"]),
    );
    expect(toggleNav(hidden, all, "notes/notes").hidden).toEqual([]);
  });
});

describe("the preferences store", () => {
  const saved = prefs(["notes/notes"], ["goals/goals"]);

  it("loads the user's preferences, and null when there are none or they are broken", async () => {
    const urls: string[] = [];
    const store = createNavPrefs(async (url) => {
      urls.push(url);
      return Response.json({ value: saved });
    });
    const seen: unknown[] = [];
    const stop = store.subscribe(() => seen.push(store.get()));
    await store.load();
    expect(store.get()).toEqual({ prefs: saved });
    expect(urls).toEqual([NAV_URL]);
    stop();
    const broken = createNavPrefs(async () => Response.json({ value: { version: 9 } }));
    await broken.load();
    expect(broken.get().prefs).toBeNull();
    const failing = createNavPrefs(async () => {
      throw new Error("offline");
    });
    await failing.load();
    expect(failing.get().prefs).toBeNull();
    const missing = createNavPrefs(async () => new Response("", { status: 401 }));
    await missing.load();
    expect(missing.get().prefs).toBeNull();
    expect(seen).toEqual([{ prefs: saved }]);
  });

  it("lets the latest load win", async () => {
    let answer: (value: Response) => void = () => {};
    let calls = 0;
    const store = createNavPrefs(
      () =>
        new Promise<Response>((resolve) => {
          calls++;
          if (calls === 1) answer = resolve;
          else resolve(Response.json({ value: saved }));
        }),
    );
    const first = store.load();
    await store.load();
    answer(Response.json({ value: prefs([]) }));
    await first;
    expect(store.get().prefs).toEqual(saved);
  });

  it("shows a change at once, puts it, and puts back the old one if the server refuses", async () => {
    const bodies: unknown[] = [];
    let status = 200;
    const store = createNavPrefs(async (_, init) => {
      if (init?.method === "PUT") bodies.push(JSON.parse(String(init.body)));
      return status === 200 ? Response.json({}) : Response.json({ error: { message: "order.1: twice" } }, { status });
    });
    await store.save(saved);
    expect(store.get()).toEqual({ prefs: saved });
    await store.save(null);
    expect(bodies).toEqual([{ value: saved }, { value: prefs([]) }]);
    expect(store.get()).toEqual({ prefs: null });
    status = 400;
    await store.save(saved);
    expect(store.get()).toEqual({ prefs: null, error: "order.1: twice" });
    const offline = createNavPrefs(async () => {
      throw new Error("offline");
    });
    await offline.save(saved);
    expect(offline.get()).toEqual({ prefs: null, error: "offline" });
    const bare = createNavPrefs(async () => new Response("", { status: 502 }));
    await bare.save(saved);
    expect(bare.get().error).toBe("sidebar: 502");
  });
});
