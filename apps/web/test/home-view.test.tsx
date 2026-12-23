import type { KpiSpec } from "@tansuhq/ui/spec";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { FormatContext, ScopeContext } from "../src/blocks/context.ts";
import { createDataScope } from "../src/blocks/data.ts";
import type { CatalogWidget } from "../src/catalog.ts";
import { type Arranging, HomeView, homeArranging } from "../src/home/HomePage.tsx";
import { defaultLayout, type HomeAction, homeReducer, homeStart, resolveHome } from "../src/home/layout.ts";
import { createI18n } from "../src/i18n.ts";

const kpi: KpiSpec = { spec: 1, type: "kpi", title: "toy:kpi.count", data: { path: "kpi" }, format: "number" };
const widget = (id: string, w: number, h: number): CatalogWidget => ({
  plugin: "toy",
  id,
  title: `toy:widgets.${id}`,
  size: { w, h },
  spec: kpi,
});
const A = widget("a", 4, 1);
const B = widget("b", 8, 2);

async function render(view: Parameters<typeof HomeView>[0]) {
  const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}", { status: 404 }) });
  i18n.addResourceBundle("en", "toy", { widgets: { a: "Alpha", b: "Beta" }, kpi: { count: "Count" } });
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <FormatContext
        value={{ numberLocale: "en-US", currency: "EUR", currencyExponent: 2, language: "en", timeZone: "UTC" }}
      >
        <ScopeContext value={createDataScope(() => new Promise(() => {}))}>
          <HomeView {...view} />
        </ScopeContext>
      </FormatContext>
    </I18nextProvider>,
  );
}

const noop = () => {};
function arranging(over: Partial<Arranging> = {}): Arranging {
  return {
    layout: defaultLayout([A, B]),
    available: [],
    saving: false,
    reset: defaultLayout([A, B]),
    change: noop,
    save: noop,
    cancel: noop,
    ...over,
  };
}

describe("HomeView", () => {
  it("shows the widgets in order at their sizes, with an Arrange button", async () => {
    const { entries } = resolveHome(defaultLayout([B, A]), [A, B]);
    const html = await render({ entries, arranging: null, onArrange: noop });
    expect(html).toContain(">Arrange<");
    expect(html.indexOf("md:col-span-8 md:row-span-2")).toBeLessThan(html.indexOf("md:col-span-4 md:row-span-1"));
    expect(html.match(/aria-busy="true"/g)).toHaveLength(2);
  });

  it("shows only the title while the saved layout loads, and says when Home is empty", async () => {
    const loading = await render({ loading: true, entries: [], arranging: null });
    expect(loading).toContain('aria-busy="true"');
    expect(loading).not.toContain("No widgets yet.");
    expect(loading).not.toContain("Arrange");
    expect(await render({ entries: [], arranging: null })).toContain("No widgets yet.");
    expect(await render({ entries: [], arranging: arranging() })).toContain("Home is empty: add a widget.");
  });

  it("leaves a placeholder for a widget that is gone, with the reason and a way to remove it", async () => {
    const layout = defaultLayout([A, B]);
    const { entries } = resolveHome(layout, [A], [{ plugin: "toy", kind: "widget", id: "b", reason: "requires x@1" }]);
    const html = await render({ entries, arranging: null, onRemove: noop });
    expect(html).toContain("toy/b is not available any more.");
    expect(html).toContain("requires x@1");
    expect(html).toContain(">Remove from Home<");
    expect(await render({ entries, arranging: null })).not.toContain("Remove from Home");
  });

  it("while arranging, gives each widget labelled tools, disabled where they cannot act", async () => {
    const { entries } = resolveHome(defaultLayout([A, B]), [A, B]);
    const html = await render({
      entries,
      arranging: arranging({ said: { key: "home.said.moved", values: { widget: "Beta", position: 1, count: 2 } } }),
    });
    expect(html).not.toContain(">Arrange<");
    expect(html).toContain('aria-label="Alpha, 1 of 2, 4 columns by 1 rows"');
    expect(html).toContain('aria-describedby="home-keys"');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Move Alpha earlier"/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Move Beta later"/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*aria-label="Move Alpha later"/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Make Alpha shorter"/);
    expect(html).toContain('aria-label="Remove Beta"');
    expect(html).toContain("Beta moved to position 1 of 2.");
    expect(html).toContain(">Save<");
    expect(html).toContain(">Reset to default<");
    expect(html).not.toContain("Add a widget");
  });

  it("offers the widgets not on Home, and shows a failed save", async () => {
    const { entries, available } = resolveHome(defaultLayout([A]), [A, B]);
    const html = await render({ entries, arranging: arranging({ available, error: "offline", saving: true }) });
    expect(html).toContain("Add a widget");
    expect(html).toContain('<option value="toy/b">Beta</option>');
    expect(html).toContain("Could not save: offline");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Save</);
  });

  it("marks a gone widget while arranging with its reason", async () => {
    const { entries } = resolveHome(
      defaultLayout([A]),
      [],
      [{ plugin: "toy", kind: "widget", id: "a", reason: "off" }],
    );
    const html = await render({ entries, arranging: arranging({ layout: defaultLayout([A]) }) });
    expect(html).toContain('aria-label="toy/a, 1 of 1, 4 columns by 1 rows"');
    expect(html).toContain(">off<");
  });
});

describe("homeArranging", () => {
  it("is null outside arranging, and wires the reducer while arranging", () => {
    const actions: HomeAction[] = [];
    const dispatch = (action: HomeAction) => actions.push(action);
    expect(homeArranging(homeStart, dispatch, [], defaultLayout([]), noop)).toBeNull();
    const layout = defaultLayout([A]);
    let state = homeReducer({ ...homeStart, saved: null }, { type: "arrange", current: layout });
    state = homeReducer(state, { type: "failed", message: "offline" });
    const props = homeArranging({ ...state, said: { key: "k", values: {} } }, dispatch, [B], layout, noop);
    expect(props).toMatchObject({ layout, available: [B], saving: false, error: "offline", said: { key: "k" } });
    props?.change(defaultLayout([]));
    props?.change(layout, { key: "home.said.added", values: {} });
    props?.cancel();
    expect(actions).toEqual([
      { type: "change", layout: defaultLayout([]) },
      { type: "change", layout, said: { key: "home.said.added", values: {} } },
      { type: "cancel" },
    ]);
  });
});
