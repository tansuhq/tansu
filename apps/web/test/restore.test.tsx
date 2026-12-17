import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "../src/i18n.ts";
import { RestoreView } from "../src/settings/BackupsSection.tsx";
import {
  canRestore,
  type Picked,
  RESTORE_START,
  type RestoreAction,
  type RestoreEvents,
  type RestoreState,
  restoreEvents,
  restoreHandlers,
  restoreReducer,
  uploadRestore,
} from "../src/settings/restore.ts";

const picked = Object.assign(new Blob(["SQLite format 3"]), { name: "tansu.sqlite" }) as Picked;
const ready = restoreReducer(restoreReducer(RESTORE_START, { type: "pick", file: picked }), {
  type: "confirm",
  value: true,
});
const idle: RestoreEvents = { onPick: () => {}, onConfirm: () => {}, onSubmit: () => {} };

async function render(node: React.ReactNode, language: "en" | "it" = "en") {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

async function submit(state: RestoreState, fetch: (url: string, init?: RequestInit) => Promise<Response>) {
  const seen: RestoreAction[] = [];
  restoreEvents(state, (action) => seen.push(action), fetch).onSubmit();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return seen;
}

describe("restore state", () => {
  it("needs a file and the confirmation, and a new file asks again", () => {
    expect(canRestore(RESTORE_START)).toBe(false);
    expect(canRestore(restoreReducer(RESTORE_START, { type: "pick", file: picked }))).toBe(false);
    expect(canRestore(ready)).toBe(true);
    expect(restoreReducer(ready, { type: "pick", file: null })).toEqual(RESTORE_START);
    expect(canRestore(restoreReducer(ready, { type: "busy" }))).toBe(false);
  });

  it("keeps the refusal until the next step, and stops after a success", () => {
    const refused = restoreReducer(ready, { type: "answered", result: { ok: false, code: "corrupt" } });
    expect(refused).toMatchObject({ code: "corrupt", busy: false });
    expect(restoreReducer(refused, { type: "confirm", value: false })).not.toHaveProperty("code");
    const done = restoreReducer(ready, { type: "answered", result: { ok: true, backup: "tansu-change-x.sqlite" } });
    expect(done.done).toEqual({ backup: "tansu-change-x.sqlite" });
    expect(canRestore(done)).toBe(false);
  });
});

describe("restore events", () => {
  it("uploads the file as the raw body with the SQLite type", async () => {
    let sent: RequestInit | undefined;
    const seen = await submit(ready, async (url, init) => {
      expect(url).toBe("/api/_tansu/restore");
      sent = init;
      return new Response(JSON.stringify({ restarting: true, backup: "tansu-change-x.sqlite" }), { status: 202 });
    });
    expect(sent).toMatchObject({ method: "POST", body: picked });
    expect(new Headers(sent?.headers).get("content-type")).toBe("application/vnd.sqlite3");
    expect(seen).toEqual([
      { type: "busy" },
      { type: "answered", result: { ok: true, backup: "tansu-change-x.sqlite" } },
    ]);
  });

  it("reports the server's refusal, an unreadable answer and a lost server", async () => {
    const refused = await submit(
      ready,
      async () => new Response(JSON.stringify({ error: { code: "newer_schema" } }), { status: 422 }),
    );
    expect(refused[1]).toEqual({ type: "answered", result: { ok: false, code: "newer_schema" } });
    expect(await uploadRestore(async () => new Response("<html>", { status: 502 }), picked)).toEqual({
      ok: false,
      code: "unknown",
    });
    expect(await uploadRestore(async () => new Response("", { status: 202 }), picked)).toEqual({
      ok: true,
      backup: "",
    });
    const lost = await submit(ready, async () => {
      throw new TypeError("offline");
    });
    expect(lost[1]).toEqual({ type: "answered", result: { ok: false, code: "offline" } });
  });

  it("sends nothing without the confirmation, and maps DOM events", async () => {
    const never = async () => {
      throw new Error("no request expected");
    };
    expect(await submit(restoreReducer(ready, { type: "confirm", value: false }), never)).toEqual([]);
    const seen: string[] = [];
    const on = restoreHandlers({
      onPick: (file) => seen.push(`pick:${file?.name ?? "none"}`),
      onConfirm: (value) => seen.push(`confirm:${value}`),
      onSubmit: () => seen.push("submit"),
    });
    on.pick({ target: { files: [picked] } });
    on.pick({ target: { files: null } });
    on.confirm({ target: { checked: true } });
    on.submit({ preventDefault: () => seen.push("prevented") });
    expect(seen).toEqual(["pick:tansu.sqlite", "pick:none", "confirm:true", "prevented", "submit"]);
    const dispatched: RestoreAction[] = [];
    const events = restoreEvents(RESTORE_START, (action) => dispatched.push(action), never);
    events.onPick(picked);
    events.onConfirm(true);
    expect(dispatched).toEqual([
      { type: "pick", file: picked },
      { type: "confirm", value: true },
    ]);
  });
});

describe("RestoreView", () => {
  it("offers the download, and the upload only once confirmed", async () => {
    const start = await render(<RestoreView state={RESTORE_START} events={idle} />);
    expect(start).toContain('href="/api/_tansu/database"');
    expect(start).toMatch(/<button type="submit" disabled=""/);
    expect(start.match(/<input[^>]*type="checkbox"[^>]*>/)?.[0]).toContain('disabled=""');
    const html = await render(<RestoreView state={ready} events={idle} />);
    expect(html).not.toMatch(/<button type="submit" disabled=""/);
    expect(html).toContain("replaces all data");
  });

  it("explains a refusal, shows the upload running, and tells what happens after a success", async () => {
    const refused = restoreReducer(ready, { type: "answered", result: { ok: false, code: "newer_schema" } });
    expect(await render(<RestoreView state={refused} events={idle} />, "it")).toContain(
      "Aggiorna prima questa istanza.",
    );
    expect(await render(<RestoreView state={restoreReducer(ready, { type: "busy" })} events={idle} />)).toContain(
      "Uploading…",
    );
    const done = restoreReducer(ready, { type: "answered", result: { ok: true, backup: "tansu-change-x.sqlite" } });
    const html = await render(<RestoreView state={done} events={idle} />);
    expect(html).toContain("tansu-change-x.sqlite");
    expect(html).not.toContain("restore-file");
  });
});
