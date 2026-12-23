import { mapTabs, notationOf, tabMonth } from "@tansuhq/sdk/tabular";
import { formatValue } from "@tansuhq/ui";
import {
  BUTTON,
  Card,
  Choice,
  CONTROL,
  Labelled,
  MappingEditor,
  MappingPreview,
  ProblemList,
  unmapped,
} from "@tansuhq/ui/mapping";
import type { Translate } from "@tansuhq/ui/page";
import { behind } from "../batches.ts";
import type { BridgeInfo } from "../bridges.ts";
import { sheetUrl } from "../client.ts";
import type { Setup } from "../routes.ts";
import type { Link, Mirror } from "../schema.ts";
import type { Asked, Draft, Opened, Outcome, Panel, State } from "./panel.ts";

// What the page shows, from what it is given: the state is panel.ts's.

const key = (name: string) => `google-sheets:${name}`;
/** The choice of every tab named as a month, among the tabs' numbers. */
const MONTHS = "months";
type Look = { setup: Setup; language: string; t: Translate };

/** The way in through a Google Cloud project, which also lets Tansu write. */
export function CloudSteps({ t }: { t: Translate }) {
  return (
    <Card title={t(key("page.cloud"))}>
      <p className="text-sm">{t(key("page.cloudIntro"))}</p>
      <ol className="list-decimal ps-5 text-sm">
        {["step1", "step2", "step3"].map((step) => (
          <li key={step}>{t(key(`page.${step}`))}</li>
        ))}
      </ol>
    </Card>
  );
}

/** Asks for a spreadsheet's link, or for another address. */
function SheetForm(props: {
  action: "open" | "mirror" | "bridge" | "publish";
  label?: string;
  start?: string;
  busy: boolean;
  t: Translate;
  onSubmit(url: string): void;
}) {
  const { action, label = "url", start = "", busy, t, onSubmit } = props;
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(String(new FormData(event.currentTarget).get("url") ?? ""));
      }}
    >
      <div className="grow">
        <Labelled label={t(key(`page.${label}`))}>
          {(id) => (
            <input id={id} name="url" type="url" required maxLength={500} defaultValue={start} className={CONTROL} />
          )}
        </Labelled>
      </div>
      <button type="submit" className={BUTTON.primary} disabled={busy}>
        {t(key(`actions.${action}`))}
      </button>
    </form>
  );
}

export function Connect(props: {
  account: string | null;
  opened: Opened | null;
  draft: Draft | null;
  busy: boolean;
  t: Translate;
  onOpen(url: string): void;
  onChoose(tab: number | null): void;
}) {
  const { account, opened, draft, busy, t, onOpen, onChoose } = props;
  const chosen = draft && !draft.link ? String(draft.tabId ?? MONTHS) : "";
  const months = opened?.tabs.filter(({ title }) => tabMonth(title)).length ?? 0;
  return (
    <Card title={t(key("page.connect"))}>
      <p className="text-sm wrap-anywhere">
        {account === null ? t(key("page.shareScript")) : t(key("page.share"), { account })}
      </p>
      <SheetForm action="open" busy={busy} t={t} onSubmit={onOpen} />
      {opened ? (
        <Choice
          label={t(key("page.tab"), { title: opened.title })}
          value={chosen}
          options={[
            ...(chosen === "" ? [{ value: "", label: t(key("page.chooseTab")) }] : []),
            ...(months > 0 ? [{ value: MONTHS, label: t(key("page.months"), { count: String(months) }) }] : []),
            ...opened.tabs.map(({ id, title }) => ({ value: String(id), label: title })),
          ]}
          onChange={(id) => onChoose(id === MONTHS ? null : Number(id))}
        />
      ) : null}
    </Card>
  );
}

export function DraftEditor(
  props: Look & { draft: Draft; busy: boolean; onChange(draft: Draft): void; onSave(): void; onCancel(): void },
) {
  const { draft, setup, language, busy, t, onChange, onSave, onCancel } = props;
  const { link, tab, table, total, name, mapping } = draft;
  const mapped =
    unmapped(mapping).length === 0 ? mapTabs([{ title: tab, table }], mapping, setup.currencyExponent) : null;
  return (
    <Card title={t(key("page.reading"), { tab })}>
      {link ? null : (
        <Labelled label={t(key("page.name"))} help={t(key("page.nameHelp"))}>
          {(id) => (
            <input
              id={id}
              type="text"
              maxLength={100}
              value={name}
              onChange={(event) => onChange({ ...draft, name: event.currentTarget.value })}
              className={CONTROL}
            />
          )}
        </Labelled>
      )}
      <MappingEditor
        {...{ table, mapping, t }}
        datasets={link ? [mapping.dataset] : setup.datasets}
        usual={notationOf(setup.numberLocale)}
        monthTab={tabMonth(tab) !== null}
        onChange={(next) => onChange({ ...draft, mapping: next })}
      />
      {mapped ? (
        <>
          <h3 className="text-sm text-text-muted">{t(key("page.preview"), { currency: setup.currency })}</h3>
          {total > table.length ? (
            <p className="text-sm">{t(key("page.sample"), { rows: String(table.length), total: String(total) })}</p>
          ) : null}
          <MappingPreview dataset={mapping.dataset} mapped={mapped} format={{ ...setup, language }} t={t} />
        </>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={BUTTON.primary}
          disabled={busy || !mapped?.rows.length || name.trim() === ""}
          onClick={onSave}
        >
          {t(key(link ? "actions.save" : "actions.connect"))}
        </button>
        <button type="button" className={BUTTON.secondary} disabled={busy} onClick={onCancel}>
          {t(key("actions.cancel"))}
        </button>
      </div>
    </Card>
  );
}

/** A moment as the user's clock shows it. */
const moment = (iso: string, { setup, language }: Look) => {
  const at = new Date(iso);
  const day = [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((part) => String(part).padStart(2, "0"));
  const time = at.toLocaleTimeString(setup.numberLocale, { hour: "2-digit", minute: "2-digit" });
  return `${formatValue("date", day.join("-"), { ...setup, language })} ${time}`;
};

/** How a link's last sync went. */
export function LastSync({ link, ...look }: Look & { link: Link }) {
  const { t } = look;
  const { report, syncedAt, mapping } = link;
  if (!report) return <p className="text-sm">{t(key("report.never"))}</p>;
  const { problem, columns = [], counts, left, rejected, newColumns = [] } = report;
  const at = moment(report.at, look);
  return (
    <div className="flex flex-col gap-1 text-sm">
      {problem ? (
        <>
          <p className="text-bad">{t(key(`problems.${problem}`), { columns: columns.join(", ") })}</p>
          <p>
            {t(key("report.failed"), { at })}
            {syncedAt ? ` ${t(key("report.last"), { at: moment(syncedAt, look) })}` : ""}
          </p>
        </>
      ) : (
        <p>
          {t(key("report.done"), {
            at,
            ...Object.fromEntries(Object.entries(counts ?? {}).map(([k, v]) => [k, String(v)])),
          })}
        </p>
      )}
      {left ? (
        <>
          <ProblemList dataset={mapping.dataset} problems={left.first} count={left.count} t={t} />
          {problem ? null : <p>{t(key("report.held"))}</p>}
        </>
      ) : null}
      {rejected ? (
        <ul className="list-disc ps-5 text-bad">
          {rejected.first.map(({ line, tab = "", reason }) => (
            <li key={`${tab} ${line}`}>
              {tab ? `${tab} · ` : ""}
              {t(key("report.rejected"), { line: String(line), reason: t(reason) })}
            </li>
          ))}
          {rejected.count > rejected.first.length ? (
            <li>{t("mapping:more", { count: String(rejected.count - rejected.first.length) })}</li>
          ) : null}
        </ul>
      ) : null}
      {newColumns.length > 0 ? <p>{t(key("report.newColumns"), { columns: newColumns.join(", ") })}</p> : null}
    </div>
  );
}

const buttons =
  (busy: boolean, t: Translate) =>
  (action: string, onClick: () => void, look: keyof typeof BUTTON = "secondary") => (
    <button type="button" className={BUTTON[look]} disabled={busy} onClick={onClick}>
      {t(key(`actions.${action}`))}
    </button>
  );

function OpenSheet({ href, t }: { href: string; t: Translate }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="underline hover:opacity-80 active:opacity-60">
      {t(key("actions.sheet"))}
    </a>
  );
}

export function Links(props: Look & { links: readonly Link[]; asked: Asked | null; busy: boolean; panel: Panel }) {
  const { what, id: askedOf } = props.asked ?? {};
  const { links, busy, panel, ...look } = props;
  const { t } = look;
  if (links.length === 0) return <p className="text-sm">{t(key("page.none"))}</p>;
  const button = buttons(busy, t);
  return (
    <ul className="flex flex-col gap-grid">
      {links.map((link) => (
        <li key={link.id} className="flex flex-col gap-2">
          <p className="font-bold">{link.name}</p>
          <p className="text-sm text-text-muted">
            {t(key(link.tabId === null ? "page.aboutMonths" : "page.about"), {
              dataset: t(`mapping:datasets.${link.mapping.dataset}`),
              tab: link.tabTitle,
              title: link.spreadsheetTitle,
            })}{" "}
            <OpenSheet href={sheetUrl(link.spreadsheetId, link.tabId ?? undefined)} t={t} />
          </p>
          {link.paused ? <p className="text-sm">{t(key("page.paused"))}</p> : null}
          <LastSync link={link} {...look} />
          {askedOf === link.id && (what === "release" || what === "remove") ? (
            <div role="alert" className="flex flex-col gap-2">
              <p className="text-sm">
                {t(key(`confirm.${what}`))}
                {what === "release" && link.report && behind(link.report) > 0
                  ? ` ${t(key("confirm.left"), { count: String(behind(link.report)) })}`
                  : ""}
              </p>
              <div className="flex flex-wrap gap-2">
                {button(what, () => panel[what](link), "primary")}
                {button("cancel", () => panel.ask(null))}
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {button("sync", () => panel.sync(link))}
              {button("edit", () => panel.edit(link))}
              {button(link.paused ? "resume" : "pause", () => panel.pause(link))}
              {button("release", () => panel.ask({ id: link.id, what: "release" }))}
              {button("remove", () => panel.ask({ id: link.id, what: "remove" }))}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The scripts in the user's sheets, and how to put one in. */
export function Bridges(props: {
  bridges: readonly BridgeInfo[];
  asked: Asked | null;
  busy: boolean;
  t: Translate;
  panel: Panel;
}) {
  const { bridges, asked, busy, t, panel } = props;
  const button = buttons(busy, t);
  return (
    <Card title={t(key("page.bridge"))}>
      <p className="text-sm">{t(key("page.bridgeIntro"))}</p>
      <SheetForm action="bridge" busy={busy} t={t} onSubmit={panel.bridge} />
      <ul className="flex flex-col gap-grid">
        {bridges.map((bridge) => (
          <li key={bridge.id} className="flex flex-col gap-2">
            <p>
              <span className="font-bold">{bridge.spreadsheetTitle ?? t(key("page.newSheet"))}</span>{" "}
              <OpenSheet href={sheetUrl(bridge.spreadsheetId)} t={t} />
            </p>
            {bridge.script === null ? null : (
              <>
                <ol className="list-decimal ps-5 text-sm">
                  {(bridge.url === null
                    ? ["paste", "deploy", "access", "allow", "address"]
                    : ["replace", "redeploy", "address"]
                  ).map((step) => (
                    <li key={step}>{t(key(`script.${step}`))}</li>
                  ))}
                </ol>
                <Labelled label={t(key("page.script"))}>
                  {(id) => (
                    <textarea
                      id={id}
                      readOnly
                      rows={8}
                      value={bridge.script ?? ""}
                      onFocus={(event) => event.currentTarget.select()}
                      className="w-full border-hairline bg-surface-sunken p-2 font-mono text-sm text-text"
                    />
                  )}
                </Labelled>
                <SheetForm
                  action="publish"
                  label="scriptUrl"
                  start={bridge.url ?? ""}
                  busy={busy}
                  t={t}
                  onSubmit={(url) => panel.publish(bridge, url)}
                />
              </>
            )}
            {asked?.what === "forget" && asked.id === bridge.id ? (
              <div role="alert" className="flex flex-col gap-2">
                <p className="text-sm">{t(key("confirm.forget"))}</p>
                <div className="flex flex-wrap gap-2">
                  {button("forget", () => panel.forget(bridge), "primary")}
                  {button("cancel", () => panel.ask(null))}
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {bridge.script === null ? button("renew", () => panel.bridge(bridge.spreadsheetId)) : null}
                {button("forget", () => panel.ask({ id: bridge.id, what: "forget" }))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** How a copy's last try went. */
function LastCopy({ mirror, ...look }: Look & { mirror: Mirror }) {
  const { t } = look;
  const { report, copiedAt } = mirror;
  if (!report) return null;
  const { problem, blank = [] } = report;
  return (
    <div className="flex flex-col gap-1 text-sm">
      {problem ? <p className="text-bad">{t(key(`problems.${problem}`))}</p> : null}
      {copiedAt ? <p>{t(key("report.copied"), { at: moment(copiedAt, look) })}</p> : null}
      {blank.length > 0 ? (
        <p>{t(key("report.blank"), { totals: blank.map((total) => t(key(`totals.${total}`))).join(", ") })}</p>
      ) : null}
    </div>
  );
}

/** The spreadsheets Tansu copies its data into. */
export function Mirrors(
  props: Look & { account: string; mirrors: readonly Mirror[]; asked: Asked | null; busy: boolean; panel: Panel },
) {
  const { account, mirrors, asked, busy, panel, ...look } = props;
  const { t } = look;
  const button = buttons(busy, t);
  return (
    <Card title={t(key("page.mirror"))}>
      <p className="text-sm">{t(key("page.mirrorIntro"))}</p>
      <p className="text-sm wrap-anywhere">{t(key("page.shareEditor"), { account })}</p>
      <SheetForm action="mirror" busy={busy} t={t} onSubmit={panel.mirror} />
      <ul className="flex flex-col gap-grid">
        {mirrors.map((mirror) => (
          <li key={mirror.id} className="flex flex-col gap-2">
            <p>
              <span className="font-bold">{mirror.spreadsheetTitle}</span>{" "}
              <OpenSheet href={sheetUrl(mirror.spreadsheetId)} t={t} />
            </p>
            <LastCopy mirror={mirror} {...look} />
            {asked?.what === "stop" && asked.id === mirror.id ? (
              <div role="alert" className="flex flex-col gap-2">
                <p className="text-sm">{t(key("confirm.stop"))}</p>
                <div className="flex flex-wrap gap-2">
                  {button("stop", () => panel.stop(mirror), "primary")}
                  {button("cancel", () => panel.ask(null))}
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {button("copy", () => panel.copy(mirror))}
                {button("stop", () => panel.ask({ id: mirror.id, what: "stop" }))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function Result({ outcome, t }: { outcome: Outcome; t: Translate }) {
  if (outcome.kind === "refused")
    return (
      <p role="alert" className="text-bad">
        {t(outcome.key)}
      </p>
    );
  const said = () => {
    switch (outcome.kind) {
      case "removed":
        return t(key("result.removed"), { deleted: String(outcome.deleted) });
      case "released": {
        const released = t(key("result.released"), { released: String(outcome.released) });
        return outcome.dropped > 0
          ? `${released} ${t(key("result.dropped"), { dropped: String(outcome.dropped) })}`
          : released;
      }
      default:
        return t(key(`result.${outcome.kind}`));
    }
  };
  return <p role="status">{said()}</p>;
}

/** The whole page; empty until its words and the plugin's first answer are here. */
export function Page(props: { state: State; panel: Panel; language: string; t: Translate | null }) {
  const { state, panel, language, t } = props;
  const { setup, links, mirrors, bridges, opened, draft, outcome, asked, busy } = state;
  const result = outcome && t ? <Result outcome={outcome} t={t} /> : null;
  if (!t || !setup) return result ?? <div aria-busy="true" />;
  const look = { setup, language, t };
  const canRead = setup.account !== null || bridges.some(({ url }) => url !== null);
  return (
    <div className="flex flex-col gap-grid" aria-busy={busy}>
      <h1 className="font-display text-2xl">{t(key("name"))}</h1>
      {setup.datasets.length === 0 ? <p role="alert">{t(key("page.noPlugins"))}</p> : null}
      {canRead ? (
        <Connect {...{ account: setup.account, opened, draft, busy, t }} onOpen={panel.open} onChoose={panel.choose} />
      ) : (
        <p>{t(key("page.start"))}</p>
      )}
      {result}
      {draft ? (
        <DraftEditor
          {...{ draft, busy, ...look }}
          onChange={panel.change}
          onSave={panel.save}
          onCancel={panel.cancel}
        />
      ) : null}
      {canRead || links.length > 0 ? (
        <Card title={t(key("page.links"))}>
          <Links {...{ links, asked, busy, panel, ...look }} />
        </Card>
      ) : null}
      <Bridges {...{ bridges, asked, busy, t, panel }} />
      {setup.account === null ? (
        <CloudSteps t={t} />
      ) : (
        <Mirrors {...{ account: setup.account, mirrors, asked, busy, panel, ...look }} />
      )}
    </div>
  );
}
