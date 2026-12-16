import { describe, expect, it } from "vitest";
import { buildNav, type NavEntry, pageHref } from "../src/nav.ts";

const titles: Record<string, string> = {
  "goals:pages.goals": "Goals",
  "budget:pages.month": "Month",
  "budget:pages.year": "Year",
  "budget:nav.group": "Budget",
  "notes:pages.notes": "Notes",
  "alpha:pages.a": "Alpha",
  "zeta:pages.z": "Zeta",
  "shared:nav.group": "Planning",
  "plan:pages.plan": "Plan",
};
const t = (key: string) => titles[key] ?? key;

const entry = (plugin: string, page: string, weight: number, group?: string): NavEntry => ({
  plugin,
  page,
  title: `${plugin}:pages.${page}`,
  icon: "target",
  weight,
  ...(group ? { group } : {}),
});

describe("buildNav", () => {
  it("gives a direct item for an entry without a group", () => {
    expect(buildNav([entry("goals", "goals", 60)], t, "en")).toEqual([
      { kind: "item", key: "goals/goals", href: "/p/goals/goals", title: "Goals", icon: "target" },
    ]);
  });

  it("gathers entries that share a group into one collapsible group, from any plugin", () => {
    const nav = buildNav(
      [entry("budget", "year", 30, "budget:nav.group"), entry("budget", "month", 20, "budget:nav.group")],
      t,
      "en",
    );
    expect(nav).toEqual([
      {
        kind: "group",
        key: "budget:nav.group",
        title: "Budget",
        items: [
          { kind: "item", key: "budget/month", href: "/p/budget/month", title: "Month", icon: "target" },
          { kind: "item", key: "budget/year", href: "/p/budget/year", title: "Year", icon: "target" },
        ],
      },
    ]);
    const shared = buildNav(
      [entry("plan", "plan", 50, "shared:nav.group"), entry("notes", "notes", 50, "shared:nav.group")],
      t,
      "en",
    );
    expect(shared).toHaveLength(1);
    expect(shared[0]?.kind === "group" && shared[0].items.map((item) => item.key)).toEqual([
      "notes/notes",
      "plan/plan",
    ]);
  });

  it("keeps a group of one as a direct item", () => {
    expect(buildNav([entry("goals", "goals", 60, "budget:nav.group")], t, "en")).toEqual([
      { kind: "item", key: "goals/goals", href: "/p/goals/goals", title: "Goals", icon: "target" },
    ]);
  });

  it("sorts by weight, lower first, then by title in the user's language; a group weighs its lightest entry", () => {
    const nav = buildNav(
      [
        entry("zeta", "z", 10),
        entry("alpha", "a", 10),
        entry("notes", "notes", 5),
        entry("budget", "year", 50, "budget:nav.group"),
        entry("budget", "month", 8, "budget:nav.group"),
      ],
      t,
      "en",
    );
    expect(nav.map((node) => node.title)).toEqual(["Notes", "Budget", "Alpha", "Zeta"]);
  });

  it("never nests deeper than two levels: a group holds only items", () => {
    const nav = buildNav(
      [
        entry("budget", "month", 1, "budget:nav.group"),
        entry("budget", "year", 2, "budget:nav.group"),
        entry("goals", "goals", 3),
      ],
      t,
      "en",
    );
    for (const node of nav) if (node.kind === "group") for (const item of node.items) expect(item.kind).toBe("item");
  });

  it("builds a page's address from its plugin and page ids", () => {
    expect(pageHref("savings-goals", "goals")).toBe("/p/savings-goals/goals");
  });
});
