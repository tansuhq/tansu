import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "../src/i18n.ts";
import { ExportView } from "../src/settings/BackupsSection.tsx";
import {
  IMPORT_START,
  type ImportAction,
  type ImportEvents,
  type ImportState,
  importEvents,
  importHandlers,
  importReducer,
  uploadImport,
} from "../src/settings/data-import.ts";
import type { Picked } from "../src/settings/restore.ts";

const picked = Object.assign(new Blob(["{}"], { type: "application/json" }), { name: "goals.json" }) as Picked;
const ready = importReducer(IMPORT_START, { type: "pick", file: picked });
const outcome = { plugin: "goals", result: { inserted: 2, updated: 1, skipped: 0 } };
const idle: ImportEvents = { onPick: () => {}, onSubmit: () => {} };

async function render(node: React.ReactNode, language: "en" | "it" = "en") {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

async function submit(state: ImportState, fetch: (url: string, init?: RequestInit) => Promise<Response>) {
  const seen: ImportAction[] = [];
  importEvents(state, (action) => seen.push(action), fetch).onSubmit();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return seen;
}

describe("import state", () => {
  it("clears the file after an import and keeps a refusal until the next step", () => {
    const done = importReducer(importReducer(ready, { type: "busy" }), {
      type: "answered",
      result: { ok: true, ...outcome },
    });
    expect(done).toEqual({ file: null, busy: false, done: outcome });
    const refused = importReducer(ready, { type: "answered", result: { ok: false, code: "not_importable" } });
    expect(refused).toMatchObject({ file: picked, code: "not_importable" });
    expect(importReducer(refused, { type: "pick", file: null })).toEqual(IMPORT_START);
  });
});

describe("import events", () => {
  it("send the file as JSON and report the plugin's counts", async () => {
    let sent: RequestInit | undefined;
    const seen = await submit(ready, async (url, init) => {
      expect(url).toBe("/api/_tansu/import");
      sent = init;
      return new Response(JSON.stringify({ ...outcome, backup: "b" }));
    });
    expect(sent).toMatchObject({ method: "POST", body: picked });
    expect(new Headers(sent?.headers).get("content-type")).toBe("application/json");
    expect(seen).toEqual([{ type: "busy" }, { type: "answered", result: { ok: true, ...outcome } }]);
  });

  it("report a refusal, an odd answer and a lost server; send nothing without a file", async () => {
    expect(
      await uploadImport(
        async () => new Response(JSON.stringify({ error: { code: "validation" } }), { status: 422 }),
        picked,
      ),
    ).toEqual({ ok: false, code: "validation" });
    expect(await uploadImport(async () => new Response("{}"), picked)).toEqual({ ok: false, code: "unknown" });
    const lost = await submit(ready, async () => {
      throw new TypeError("offline");
    });
    expect(lost[1]).toEqual({ type: "answered", result: { ok: false, code: "offline" } });
    const never = async () => {
      throw new Error("no request expected");
    };
    expect(await submit(IMPORT_START, never)).toEqual([]);
    expect(await submit(importReducer(ready, { type: "busy" }), never)).toEqual([]);
    const seen: string[] = [];
    const on = importHandlers({
      onPick: (file) => seen.push(file?.name ?? "none"),
      onSubmit: () => seen.push("submit"),
    });
    on.pick({ target: { files: [picked] } });
    on.pick({ target: { files: null } });
    on.submit({ preventDefault: () => seen.push("prevented") });
    expect(seen).toEqual(["goals.json", "none", "prevented", "submit"]);
    const dispatched: ImportAction[] = [];
    importEvents(IMPORT_START, (action) => dispatched.push(action), never).onPick(picked);
    expect(dispatched).toEqual([{ type: "pick", file: picked }]);
  });
});

describe("ExportView", () => {
  it("links the zip and enables the import once a file is picked", async () => {
    const start = await render(<ExportView state={IMPORT_START} events={idle} />);
    expect(start).toContain('href="/api/_tansu/export"');
    expect(start).toMatch(/<button type="submit" disabled=""/);
    expect(await render(<ExportView state={ready} events={idle} />)).not.toMatch(/<button type="submit" disabled=""/);
  });

  it("shows the counts, the upload running and a refusal, in Italian too", async () => {
    const done = importReducer(ready, { type: "answered", result: { ok: true, ...outcome } });
    expect(await render(<ExportView state={done} events={idle} />)).toContain(
      "Imported into goals: 2 added, 1 updated, 0 skipped.",
    );
    expect(await render(<ExportView state={{ ...ready, busy: true }} events={idle} />)).toContain("Importing…");
    const refused = importReducer(ready, { type: "answered", result: { ok: false, code: "not_importable" } });
    expect(await render(<ExportView state={refused} events={idle} />, "it")).toContain(
      "Nessun plugin attivo accetta questo file.",
    );
  });
});
