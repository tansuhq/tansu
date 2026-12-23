import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "../src/i18n.ts";
import { PrioritiesPanel, PrioritiesView } from "../src/settings/PrioritiesPanel.tsx";
import { moved, type PrioritiesState, saveOrder, startPriorities } from "../src/settings/priorities.ts";

const list = [{ contract: "tides@1", providers: ["harbour", "moon"] }];
const ready: PrioritiesState = { list, busy: false, failed: false };
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("the order of providers", () => {
  it("moves one by a place", () => {
    expect(moved(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
    expect(moved(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"]);
    expect(moved([], 0, 1)).toEqual([]);
  });

  it("loads the list, and shows nothing when it cannot or came too late", async () => {
    const seen: PrioritiesState[] = [];
    startPriorities(
      async () => answer({ priorities: list }),
      (state) => seen.push(state),
    );
    startPriorities(
      async () => answer({}, 500),
      (state) => seen.push(state),
    );
    startPriorities(
      async () => answer({ priorities: list }),
      (state) => seen.push(state),
    )();
    await settled();
    expect(seen).toEqual([ready]);
  });

  it("shows a change at once, sends it, and puts it back when it was refused", async () => {
    const seen: PrioritiesState[] = [];
    const sent: [string, unknown][] = [];
    const order = ["moon", "harbour"];
    const after = [{ contract: "tides@1", providers: order }];
    const send = (response: Response) => async (url: string, init?: RequestInit) => {
      sent.push([url, JSON.parse(String(init?.body))]);
      return response;
    };
    await saveOrder(send(answer({ priorities: after })), ready, "tides@1", order, (state) => seen.push(state));
    expect(seen).toEqual([
      { list: after, busy: true, failed: false },
      { list: after, busy: false, failed: false },
    ]);
    expect(sent).toEqual([["/api/_tansu/contracts/tides%401/order", { order }]]);
    await saveOrder(send(answer({}, 422)), ready, "tides@1", order, (state) => seen.push(state));
    expect(seen.at(-1)).toEqual({ ...ready, failed: true });
    await saveOrder(send(answer({})), { ...ready, busy: true }, "tides@1", order, (state) => seen.push(state));
    expect(sent).toHaveLength(2);
  });
});

describe("PrioritiesView", () => {
  const render = async (node: React.ReactNode) => {
    const i18n = await createI18n({ language: "en", fetch: async () => new Response("{}", { status: 404 }) });
    return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
  };

  it("lists the providers in order, with no way past either end", async () => {
    const html = await render(<PrioritiesView state={{ ...ready, failed: true }} onOrder={() => {}} />);
    expect(html.indexOf("harbour")).toBeLessThan(html.indexOf("moon"));
    expect(html).toMatch(/disabled=""[^>]*aria-label="Move harbour up"/);
    expect(html).toMatch(/disabled=""[^>]*aria-label="Move moon down"/);
    expect(html).not.toMatch(/disabled=""[^>]*aria-label="Move harbour down"/);
    expect(html).toContain("The order could not be saved.");
  });

  it("shows nothing while no contract has two providers", async () => {
    expect(await render(<PrioritiesPanel />)).toBe("");
  });
});
