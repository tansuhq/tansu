import type { NavPrefs } from "@tansuhq/ui/spec";
import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it } from "vitest";
import { createI18n } from "../src/i18n.ts";
import { arrangeNav, buildNav, type NavEntry } from "../src/nav.ts";
import { SidebarEditor, SidebarSection, sidebarEditor } from "../src/settings/SidebarSection.tsx";

const entry = (plugin: string, page: string, weight: number, group?: string): NavEntry => ({
  plugin,
  page,
  title: `${plugin}:pages.${page}`,
  icon: "target",
  weight,
  ...(group ? { group } : {}),
});
const nodes = buildNav(
  [entry("goals", "goals", 10), entry("budget", "month", 20, "budget:nav"), entry("budget", "year", 30, "budget:nav")],
  (key) =>
    ({
      "goals:pages.goals": "Goals",
      "budget:pages.month": "Month",
      "budget:pages.year": "Year",
      "budget:nav": "Budget",
    })[key] ?? key,
  "en",
);

async function render(element: React.ReactElement) {
  const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}", { status: 404 }) });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{element}</I18nextProvider>);
}

describe("SidebarEditor", () => {
  it("lists every entry and group with a checkbox and move buttons, disabled at the ends", async () => {
    const html = await render(<SidebarEditor all={nodes} prefs={null} onChange={() => {}} />);
    expect(html).toContain("Home and Settings always stay.");
    expect(html.match(/type="checkbox" class="[^"]*" checked=""/g)).toHaveLength(4);
    expect(html).toMatch(/disabled=""[^>]*aria-label="Move Goals up"/);
    expect(html).toMatch(/disabled=""[^>]*aria-label="Move Budget down"/);
    expect(html).toMatch(/disabled=""[^>]*aria-label="Move Month up"/);
    expect(html).not.toMatch(/disabled=""[^>]*aria-label="Move Month down"/);
    expect(html).toContain('<ul class="flex flex-col gap-1 ps-6" aria-label="Budget">');
    expect(html).not.toContain("Restore the default order");
  });

  it("unticks hidden entries, offers the default back, and shows a failed save", async () => {
    const prefs = { version: 1 as const, order: [], hidden: ["budget/year"] };
    const html = await render(
      <SidebarEditor all={arrangeNav(nodes, prefs).all} prefs={prefs} error="offline" onChange={() => {}} />,
    );
    expect(html.match(/checked=""/g)).toHaveLength(3);
    expect(html).toContain("Restore the default order");
    expect(html).toContain("Could not save: offline");
  });

  it("says when no plugin adds pages", async () => {
    expect(await render(<SidebarSection nodes={[]} />)).toContain("No plugin adds pages to the sidebar yet.");
  });
});

// Walks the elements sidebarEditor returns, to press its controls without a DOM.
type Props = Record<string, unknown> & { children?: ReactNode };
function find(node: ReactNode, match: (props: Props) => boolean): Props[] {
  if (Array.isArray(node)) return node.flatMap((child) => find(child, match));
  if (!isValidElement(node)) return [];
  const props = node.props as Props;
  return [...(match(props) ? [props] : []), ...find(props.children, match)];
}

describe("the editor's controls", () => {
  const focused: string[] = [];
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.requestAnimationFrame = (run: () => void) => run();
  // The last entry's down arrow is disabled once it gets there.
  globals.document = {
    getElementById: (id: string) => ({ disabled: id === "nav-down-goals/goals", focus: () => focused.push(id) }),
  };
  afterEach(() => {
    focused.length = 0;
  });

  const press = (prefs: NavPrefs | null, label: string) => {
    const changes: (NavPrefs | null)[] = [];
    const tree = sidebarEditor({
      all: arrangeNav(nodes, prefs).all,
      prefs,
      onChange: (next) => changes.push(next),
      t: (key, values) => `${key}${values?.entry ? `:${values.entry}` : ""}`,
    });
    const [control] = find(tree, (props) => props["aria-label"] === label || props.children === label);
    ((control as Props).onClick as () => void)();
    return changes;
  };

  it("move an entry and keep the focus on its arrows, the other one when this one is disabled", () => {
    const [moved] = press(null, "settings.sidebar.down:Goals");
    expect(arrangeNav(nodes, moved ?? null).all.map((node) => node.key)).toEqual(["budget:nav", "goals/goals"]);
    expect(focused).toEqual(["nav-up-goals/goals"]);
  });

  it("restore the default", () => {
    expect(press({ version: 1, order: [], hidden: ["goals/goals"] }, "settings.sidebar.reset")).toEqual([null]);
  });

  it("hide an entry with its checkbox", () => {
    const changes: (NavPrefs | null)[] = [];
    const tree = sidebarEditor({ all: nodes, prefs: null, onChange: (next) => changes.push(next), t: (key) => key });
    const [first] = find(tree, (props) => props.type === "checkbox");
    ((first as Props).onChange as () => void)();
    expect(changes[0]?.hidden).toEqual(["goals/goals"]);
  });
});
