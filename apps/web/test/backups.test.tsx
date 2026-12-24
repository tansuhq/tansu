import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { describe, expect, it } from "vitest";
import { createI18n } from "../src/i18n.ts";
import { BackupsSection, BackupsView } from "../src/settings/BackupsSection.tsx";
import {
  type Backup,
  type BackupsAction,
  type BackupsData,
  type BackupsEvents,
  type BackupsState,
  backupHref,
  backupsEvents,
  backupsHandlers,
  backupsReducer,
  formatSize,
  startBackups,
  takeBackup,
} from "../src/settings/backups.ts";

const instance = { baseCurrency: "EUR", currencyExponent: 2, numberLocale: "en-GB", timeZone: "Europe/Rome" };
const backup = (over: Partial<Backup>): Backup => ({
  name: "tansu-scheduled-20260601T010000000Z-0a1b2c3d.sqlite",
  kind: "scheduled",
  at: "2026-06-01T01:00:00.000Z",
  bytes: 2_400_000,
  ...over,
});
const data: BackupsData = { backups: [backup({})], schedule: { every: "day", time: "03:00", keep: 7 }, copy: null };
const ready = backupsReducer({ phase: "loading" }, { type: "loaded", result: { ok: true, value: data } });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const idle: BackupsEvents = { onEdit: () => {}, onSave: () => {}, onTake: () => {} };

async function render(node: React.ReactNode, language: "en" | "it" = "en") {
  const i18n = await createI18n({ language, fetch: async () => new Response("{}", { status: 404 }) });
  return renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
}

/** Runs one event against a fake server and returns what it dispatched. */
async function fire(
  state: BackupsState,
  pick: (events: BackupsEvents) => void,
  fetch: (url: string, init?: RequestInit) => Promise<Response>,
) {
  const seen: BackupsAction[] = [];
  pick(backupsEvents(state, (action) => seen.push(action), fetch));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return seen;
}

describe("backups state", () => {
  it("loads the list and the schedule into a draft, and fails on a refusal", () => {
    expect(ready).toEqual({
      phase: "ready",
      ...data,
      draft: { every: "day", time: "03:00", keep: "7" },
      busy: false,
    });
    expect(backupsReducer({ phase: "loading" }, { type: "loaded", result: { ok: false, code: "forbidden" } })).toEqual({
      phase: "failed",
      code: "forbidden",
    });
    expect(backupsReducer({ phase: "loading" }, { type: "busy" })).toEqual({ phase: "loading" });
  });

  it("edits the draft, saves it, and keeps the server's check on a refusal", () => {
    const edited = backupsReducer(ready, { type: "edit", field: "keep", value: "30" });
    expect(edited).toMatchObject({ draft: { every: "day", time: "03:00", keep: "30" } });
    const refused = backupsReducer(backupsReducer(edited, { type: "busy" }), {
      type: "saved",
      result: { ok: false, code: "validation", fields: { keep: "invalid" } },
    });
    expect(refused).toMatchObject({ busy: false, code: "validation", fields: { keep: "invalid" } });
    const saved = backupsReducer(refused, {
      type: "saved",
      result: { ok: true, value: { every: "day", time: "02:30", keep: 30 } },
    });
    expect(saved).toMatchObject({
      schedule: { every: "day", time: "02:30", keep: 30 },
      draft: { keep: "30" },
      done: "saved",
    });
    expect(saved).not.toHaveProperty("code");
    expect(saved).not.toHaveProperty("fields");
  });

  it("shows the list as the server left it after a backup, and a refusal without fields", () => {
    const list = [backup({ kind: "manual", name: "tansu-manual-20260602T080000000Z-0a1b2c3e.sqlite" }), backup({})];
    expect(
      backupsReducer(ready, { type: "taken", result: { ok: true, value: { ...data, backups: list } } }),
    ).toMatchObject({ backups: list, done: "taken" });
    const refused = backupsReducer(ready, { type: "taken", result: { ok: false, code: "offline" } });
    expect(refused).toMatchObject({ code: "offline", busy: false });
    expect(refused).not.toHaveProperty("fields");
  });

  it("loads once and drops a late answer", async () => {
    const seen: BackupsAction[] = [];
    startBackups(
      async () => json(data),
      (action) => seen.push(action),
    );
    startBackups(
      async () => {
        throw new TypeError("offline");
      },
      (action) => seen.push(action),
    );
    let answer: (response: Response) => void = () => {};
    const stop = startBackups(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
      (action) => seen.push(action),
    );
    stop();
    answer(json(data));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(seen).toHaveLength(2);
    expect(seen).toContainEqual({ type: "loaded", result: { ok: true, value: data } });
    expect(seen).toContainEqual({ type: "loaded", result: { ok: false, code: "offline" } });
  });
});

describe("backups events", () => {
  it("puts the draft schedule, keep as a number", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const state = backupsReducer(ready, { type: "edit", field: "keep", value: " 30 " });
    const seen = await fire(
      state,
      (events) => events.onSave(),
      async (url, init) => {
        calls.push([url, init]);
        return json({ schedule: { every: "day", time: "03:00", keep: 30 } });
      },
    );
    expect(calls[0]?.[0]).toBe("/api/_tansu/backups/schedule");
    expect(calls[0]?.[1]).toMatchObject({
      method: "PUT",
      body: JSON.stringify({ every: "day", time: "03:00", keep: 30 }),
    });
    expect(seen).toEqual([
      { type: "busy" },
      { type: "saved", result: { ok: true, value: { every: "day", time: "03:00", keep: 30 } } },
    ]);
  });

  it("switches off with the saved time and count, whatever was typed in the fields that are gone", async () => {
    let state = backupsReducer(ready, { type: "edit", field: "keep", value: "" });
    state = backupsReducer(state, { type: "edit", field: "every", value: "off" });
    let body = "";
    await fire(
      state,
      (events) => events.onSave(),
      async (_url, init) => {
        body = String(init?.body);
        return json({ schedule: { every: "off", time: "03:00", keep: 7 } });
      },
    );
    expect(JSON.parse(body)).toEqual({ every: "off", time: "03:00", keep: 7 });
  });

  it("sends a keep that is not a number for the server to refuse, with its fields", async () => {
    const state = backupsReducer(ready, { type: "edit", field: "keep", value: "" });
    let body = "";
    const seen = await fire(
      state,
      (events) => events.onSave(),
      async (_url, init) => {
        body = String(init?.body);
        return json({ error: { code: "validation", fields: { keep: "invalid" } } }, 422);
      },
    );
    expect(body).toBe('{"every":"day","time":"03:00","keep":null}');
    expect(seen[1]).toEqual({
      type: "saved",
      result: { ok: false, code: "validation", fields: { keep: "invalid" } },
    });
  });

  it("takes a backup and reads the list again; a refusal or a lost server stops there", async () => {
    const urls: string[] = [];
    const seen = await fire(
      ready,
      (events) => events.onTake(),
      async (url, init) => {
        urls.push(`${init?.method ?? "GET"} ${url}`);
        return init?.method === "POST" ? json({ backup: backup({}) }, 201) : json(data);
      },
    );
    expect(urls).toEqual(["POST /api/_tansu/backups", "GET /api/_tansu/backups"]);
    expect(seen[1]).toEqual({ type: "taken", result: { ok: true, value: data } });
    expect(await takeBackup(async () => new Response("not json", { status: 500 }))).toEqual({
      ok: false,
      code: "unknown",
    });
    const lost = await fire(
      ready,
      (events) => events.onTake(),
      async () => {
        throw new TypeError("offline");
      },
    );
    expect(lost[1]).toEqual({ type: "taken", result: { ok: false, code: "offline" } });
  });

  it("sends one request at a time, and nothing before the list loads", async () => {
    const busy = backupsReducer(ready, { type: "busy" });
    const never = async () => {
      throw new Error("no request expected");
    };
    expect(await fire(busy, (events) => events.onTake(), never)).toEqual([]);
    expect(await fire({ phase: "loading" }, (events) => events.onSave(), never)).toEqual([]);
    expect(await fire({ phase: "loading" }, (events) => events.onEdit("time", "04:00"), never)).toEqual([
      { type: "edit", field: "time", value: "04:00" },
    ]);
  });

  it("maps DOM events to the section's events", () => {
    const seen: string[] = [];
    const on = backupsHandlers({
      onEdit: (field, value) => seen.push(`${field}=${value}`),
      onSave: () => seen.push("save"),
      onTake: () => seen.push("take"),
    });
    on.every({ target: { value: "month" } });
    on.time({ target: { value: "04:15" } });
    on.keep({ target: { value: "9" } });
    let prevented = false;
    on.save({
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(seen).toEqual(["every=month", "time=04:15", "keep=9", "save"]);
    expect(prevented).toBe(true);
  });

  it("links a download and sizes a file", () => {
    expect(backupHref("tansu-manual-20260602T080000000Z-0a1b2c3e.sqlite")).toBe(
      "/api/_tansu/backups/tansu-manual-20260602T080000000Z-0a1b2c3e.sqlite",
    );
    expect(formatSize(2_400_000, "en")).toBe("2.4 MB");
    expect(formatSize(48_000, "en")).toBe("48 kB");
    expect(formatSize(10, "en")).toBe("1 kB");
  });
});

describe("BackupsView", () => {
  it("shows the schedule form, the list with downloads, and the last outcome", async () => {
    const html = await render(
      <BackupsView state={{ ...ready, done: "taken" } as BackupsState} events={idle} instance={instance} />,
    );
    expect(html).toContain('value="03:00"');
    expect(html).toContain('value="7"');
    expect(html).toContain("Every day at 03:00 (Europe/Rome), keeping the newest 7 automatic backups.");
    expect(html).toContain("1 Jun 2026, 03:00");
    expect(html).toContain("Automatic");
    expect(html).toContain("2.4 MB");
    expect(html).toContain(
      'href="/api/_tansu/backups/tansu-scheduled-20260601T010000000Z-0a1b2c3d.sqlite" download="tansu-scheduled-20260601T010000000Z-0a1b2c3d.sqlite"',
    );
    expect(html).toContain("Backup taken.");
  });

  it("says that automatic backups are off, and asks when only once a frequency is picked", async () => {
    const value: BackupsData = { ...data, schedule: { every: "off", time: "03:00", keep: 7 } };
    const off = backupsReducer({ phase: "loading" }, { type: "loaded", result: { ok: true, value } });
    const html = await render(<BackupsView state={off} events={idle} instance={instance} />);
    expect(html).toContain("Automatic backups are off.");
    expect(html).toMatch(/<option value="off" selected="">Off</);
    expect(html).not.toContain("backup-time");
    expect(html).not.toContain("backup-keep");
    const picked = backupsReducer(off, { type: "edit", field: "every", value: "week" });
    const picking = await render(<BackupsView state={picked} events={idle} instance={instance} />);
    expect(picking).toContain("backup-time");
    expect(picking).toContain("Automatic backups are off.");
    const says = (every: "week" | "month", language: "en" | "it") =>
      render(
        <BackupsView
          state={{ ...(ready as Extract<BackupsState, { phase: "ready" }>), schedule: { ...data.schedule, every } }}
          events={idle}
          instance={instance}
        />,
        language,
      );
    expect(await says("week", "en")).toContain("Every Monday at 03:00 (Europe/Rome), keeping the newest 7");
    expect(await says("month", "it")).toContain(
      "Il giorno 1 di ogni mese alle 03:00 (Europe/Rome), tenendo gli ultimi 7",
    );
  });

  it("marks a refused field, says why, and speaks Italian", async () => {
    const refused = backupsReducer(ready, {
      type: "saved",
      result: { ok: false, code: "validation", fields: { time: "invalid" } },
    });
    const html = await render(<BackupsView state={refused} events={idle} instance={instance} />, "it");
    expect(html).toMatch(/aria-invalid="true"[^>]*name="backup-time"|name="backup-time"[^>]*aria-invalid="true"/);
    expect(html).toContain("Scegli ogni quanto, e inserisci un orario HH:MM e un numero da 1 a 365.");
    const one = await render(
      <BackupsView
        state={{
          ...(ready as Extract<BackupsState, { phase: "ready" }>),
          schedule: { every: "day", time: "03:00", keep: 1 },
        }}
        events={idle}
        instance={instance}
      />,
    );
    expect(one).toContain("keeping the newest automatic backup.");
  });

  it("says when there are no backups, when loading failed, and while loading", async () => {
    const empty = backupsReducer(
      { phase: "loading" },
      {
        type: "loaded",
        result: { ok: true, value: { ...data, backups: [] } },
      },
    );
    expect(await render(<BackupsView state={empty} events={idle} instance={instance} />)).toContain("No backups yet.");
    const unknown = backupsReducer(ready, { type: "taken", result: { ok: false, code: "teapot" } });
    expect(await render(<BackupsView state={unknown} events={idle} instance={instance} />)).toContain('role="alert"');
    expect(
      await render(<BackupsView state={{ phase: "failed", code: "forbidden" }} events={idle} instance={instance} />),
    ).toContain('role="alert"');
    expect(await render(<BackupsSection instance={instance} />)).toContain('aria-busy="true"');
  });
});

describe("the copies in the second folder", () => {
  const view = (copy: BackupsData["copy"]) =>
    render(
      <BackupsView
        state={backupsReducer({ phase: "loading" }, { type: "loaded", result: { ok: true, value: { ...data, copy } } })}
        events={idle}
        instance={instance}
      />,
    );

  it("say when they last held every backup, that one is going on, and why the last one failed", async () => {
    expect(await view(null)).toContain("Backups stay on the same disk as the data");
    expect(await view({ copiedAt: null, failed: null, running: true })).toMatch(/has no copies yet.*Copying now\./s);
    const done = await view({ copiedAt: "2026-12-15T02:00:05.000Z", failed: null, running: false });
    expect(done).toContain("The second folder last had every backup on ");
    expect(done).not.toContain('role="alert"');
    const failed = await view({
      copiedAt: "2026-12-15T02:00:05.000Z",
      failed: { at: "2026-12-16T02:00:05.000Z", reason: "full" },
      running: false,
    });
    expect(failed).toMatch(
      /last had every backup.*role="alert".*The copy to the second folder failed.*Its disk is full\./s,
    );
  });

  it("are only of backups taken by hand while the automatic ones are off", async () => {
    const copy = { copiedAt: null, failed: null, running: false };
    const told = "it gets only the ones you take yourself";
    expect(await view(copy)).not.toContain(told);
    const value: BackupsData = { ...data, copy, schedule: { ...data.schedule, every: "off" } };
    const off = backupsReducer({ phase: "loading" }, { type: "loaded", result: { ok: true, value } });
    expect(await render(<BackupsView state={off} events={idle} instance={instance} />)).toContain(told);
  });

  it("are read again after a backup on demand", () => {
    const copy = { copiedAt: "2026-12-16T02:00:05.000Z", failed: null, running: false };
    expect(backupsReducer(ready, { type: "taken", result: { ok: true, value: { ...data, copy } } })).toMatchObject({
      copy,
    });
  });
});
