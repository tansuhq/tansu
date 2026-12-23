import { type ChartColours, cartesianOption, type FormatOptions, formatValue, MISSING } from "@tansuhq/ui";
import { Chart } from "@tansuhq/ui/chart";
import { type Dictionaries, type Translate, translator } from "@tansuhq/ui/page";
import { type ReactNode, useMemo } from "react";
import type { Answer } from "../answer.ts";
import type { Changes } from "./ask.ts";
import { assetsChart, type Drawing, runwayChart, sourcesChart, trajectoryChart } from "./charts.ts";
import { Controls, type Show } from "./controls.tsx";
import { monthsBetween } from "./months.ts";
import type { Root } from "./root.ts";

// The simulator for one answer: sliders on one side, what they change on the
// other. It fetches nothing, so a test renders it without a browser.

const CARD = "flex flex-col gap-2 border-token bg-surface p-card";
const TITLE = "text-sm text-text-muted";

function Card({ title, children, note }: { title: string; children: ReactNode; note?: string | undefined }) {
  return (
    <section className={CARD}>
      <h2 className={TITLE}>{title}</h2>
      {children}
      {note ? <p className="text-sm text-text-muted">{note}</p> : null}
    </section>
  );
}

const Figure = ({ children }: { children: ReactNode }) => <p className="font-display text-3xl tabular">{children}</p>;

/** Every card of headline figures, those that need no simulation first. */
export function Figures({ answer, show }: { answer: Answer; show: Show }) {
  const { kpis, runway, simulation, withoutIncome, parameters } = answer;
  if (!kpis) return null;
  const { t } = show;
  const closer = kpis.reached && kpis.reachedYearAgo ? monthsBetween(kpis.reached, kpis.reachedYearAgo) : null;
  const last = runway?.at(-1);
  const months = (value: number | null | undefined) =>
    typeof value === "number" ? t("page.months", { count: String(Math.floor(value)) }) : MISSING;
  return (
    <div className="grid gap-grid sm:grid-cols-2 xl:grid-cols-3">
      <Card
        title={t("kpi.progress")}
        note={
          kpis.progressYearAgo === null
            ? undefined
            : t("page.progressYear", { progress: show.percent(kpis.progressYearAgo) })
        }
      >
        <Figure>{show.percent(kpis.progress)}</Figure>
      </Card>
      <Card
        title={t("page.reached")}
        note={
          closer === null
            ? undefined
            : t(closer < 0 ? "page.reachedLater" : "page.reachedSooner", { count: String(Math.abs(closer)) })
        }
      >
        <Figure>{kpis.reached ? show.month(kpis.reached) : t("page.never")}</Figure>
      </Card>
      <Card
        title={t("kpi.withdrawal")}
        note={t("page.withdrawalNote", { rate: show.percent(parameters.withdrawalRate) })}
      >
        <Figure>{show.money(kpis.withdrawal)}</Figure>
      </Card>
      <Card title={t("page.assetsLast")} note={t("page.assetsLastNote")}>
        <Figure>
          {!simulation ? MISSING : simulation.depleted ? show.month(simulation.depleted) : t("page.toTheEnd")}
        </Figure>
      </Card>
      <Card title={t("page.withoutIncome")} note={t(withoutIncome ? "page.withoutIncomeNote" : "page.noFixed")}>
        <Figure>
          {!withoutIncome ? MISSING : withoutIncome.depleted ? show.month(withoutIncome.depleted) : t("page.toTheEnd")}
        </Figure>
      </Card>
      <Card title={t("kpi.runway")} note={t("page.runwayNote", { total: months(last?.total) })}>
        <Figure>{months(last?.fixed)}</Figure>
      </Card>
    </div>
  );
}

/** What stops the simulation, and what it had to do without. */
export function Notices({ answer, show }: { answer: Answer; show: Show }) {
  const { t } = show;
  const { problems, missing, warnings } = answer;
  // Without a country pack one line says it all.
  const rules = missing.length === 4 ? ["all"] : missing.map((id) => id.replace(/@\d+$/, ""));
  return (
    <>
      {problems.length > 0 ? (
        <section role="alert" className={CARD}>
          <h2 className="font-bold">{t("page.blocked")}</h2>
          <ul className="list-disc ps-5 text-sm">
            {problems.map(({ input, reason }) => (
              <li key={input}>
                {t(`problems.${reason}`, {
                  input: t(input === "expenses" || input === "assets" ? `inputs.${input}` : `settings.${input}`),
                })}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {rules.length + warnings.length > 0 ? (
        <section className={CARD}>
          <h2 className={TITLE}>{t("page.incomplete")}</h2>
          <ul className="list-disc ps-5 text-sm">
            {[...rules.map((id) => `missing.${id}`), ...warnings.map((id) => `warnings.${id}`)].map((key) => (
              <li key={key}>{t(key)}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

/** The turning points of the simulated life, in order, and the rules' own assumptions. */
export function Timeline({ answer, show }: { answer: Answer; show: Show }) {
  const { simulation, parameters, assumptions } = answer;
  if (!simulation) return null;
  const { t } = show;
  const pension = simulation.months.find(({ sources }) => sources && sources.pension > 0)?.month;
  const events = (
    [
      ["workEnds", parameters.workEnds],
      ...simulation.redemptions.map((month) => ["redemption", month] as const),
      ["fundIncome", simulation.fundIncomeFrom],
      ["pension", pension],
      ["depleted", simulation.depleted],
    ] as const
  )
    .flatMap(([key, month]) => (month ? [{ key, month }] : []))
    .sort((a, b) => a.month.localeCompare(b.month));
  return (
    <Card title={t("page.timeline")}>
      <ol className="flex flex-col gap-1 text-sm">
        {events.map(({ key, month }) => (
          <li key={`${key} ${month}`} className="flex justify-between gap-4">
            <span>{t(`events.${key}`)}</span>
            <span className="tabular">{show.month(month)}</span>
          </li>
        ))}
      </ol>
      {assumptions.length > 0 ? (
        <>
          <h3 className={TITLE}>{t("page.assumptions")}</h3>
          <dl className="flex flex-col gap-1 text-sm">
            {assumptions.map(({ label, value }) => (
              <div key={label} className="flex justify-between gap-4">
                <dt>{t(label)}</dt>
                <dd className="tabular">{show.figure(value)}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : null}
    </Card>
  );
}

function Plot({
  title,
  note,
  drawing,
  colours,
  format,
  t,
}: {
  title: string;
  note?: string;
  drawing: Drawing;
  colours: ChartColours;
  format: FormatOptions;
  t: Translate;
}) {
  // A new option redraws the chart: one per answer, theme and language.
  const option = useMemo(
    () => cartesianOption(drawing.chart, drawing.data, colours, format, { series: t, trend: t }),
    [drawing, colours, format, t],
  );
  return (
    <Card title={title} note={note}>
      <Chart option={option} label={title} />
    </Card>
  );
}

type Drawn = { answer: Answer; show: Show; colours: ChartColours; format: FormatOptions };

export function Charts({ answer, show, colours, format }: Drawn) {
  const { t } = show;
  const { simulation, trajectory, runway } = answer;
  const drawings = useMemo(
    () => ({
      assets: simulation && assetsChart(simulation),
      sources: simulation && sourcesChart(simulation),
      trajectory: trajectory && trajectoryChart(trajectory),
      runway: runway && runway.length > 1 ? runwayChart(runway) : null,
    }),
    [simulation, trajectory, runway],
  );
  const common = { colours, format, t };
  return (
    <>
      {drawings.assets ? (
        <Plot title={t("page.assetsChart")} note={t("page.nominal")} drawing={drawings.assets} {...common} />
      ) : null}
      {drawings.sources && drawings.sources.data.x.length > 0 ? (
        <Plot title={t("page.sourcesChart")} note={t("page.sourcesNote")} drawing={drawings.sources} {...common} />
      ) : null}
      {drawings.trajectory ? (
        <Plot
          title={t("charts.trajectory")}
          note={t("page.trajectoryNote")}
          drawing={drawings.trajectory}
          {...common}
        />
      ) : null}
      {drawings.runway ? <Plot title={t("page.runwayChart")} drawing={drawings.runway} {...common} /> : null}
    </>
  );
}

const BUTTON =
  "h-control self-start border-token bg-surface px-4 text-sm pressable disabled:pointer-events-none disabled:opacity-60";

/** The whole page below its title. */
export function Simulator({
  answer,
  failed,
  changes,
  onChange,
  show,
  colours,
  format,
}: Drawn & { failed: boolean; changes: Changes; onChange(changes: Changes): void }) {
  const { t } = show;
  const { growth } = answer;
  return (
    <div className="grid items-start gap-grid lg:grid-cols-[20rem_minmax(0,1fr)]">
      <section className={`${CARD} lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto`}>
        <h2 className={TITLE}>{t("page.parameters")}</h2>
        <Controls
          parameters={answer.parameters}
          now={answer.now}
          exponent={format.currencyExponent}
          changes={changes}
          show={show}
          onChange={onChange}
        />
        {growth ? (
          <p className="text-sm text-text-muted">
            {t("page.growth", { rate: show.percent(growth.rate), years: String(growth.years) })}
          </p>
        ) : null}
        <p className="text-sm text-text-muted">{t("page.unsaved")}</p>
        <button
          type="button"
          className={BUTTON}
          disabled={Object.keys(changes).length === 0}
          onClick={() => onChange({})}
        >
          {t("page.reset")}
        </button>
      </section>
      <div className="flex min-w-0 flex-col gap-grid">
        {failed ? (
          <p role="alert" className="text-sm text-bad">
            {t("page.failed")}
          </p>
        ) : null}
        <Notices answer={answer} show={show} />
        <Figures answer={answer} show={show} />
        <Charts answer={answer} show={show} colours={colours} format={format} />
        <Timeline answer={answer} show={show} />
      </div>
    </div>
  );
}

/** How the page writes figures: the instance's locale and currency, the UI's language for months. */
export function display(answer: Answer, language: string, t: Translate): { format: FormatOptions; show: Show } {
  const { baseCurrency, currencyExponent, numberLocale } = answer.instance;
  const format: FormatOptions = { numberLocale, currency: baseCurrency, currencyExponent, language };
  return {
    format,
    show: {
      t,
      money: (value) => formatValue("money", value, format),
      percent: (value) => formatValue("percent", value, { ...format, decimals: 1 }),
      figure: (value) => {
        const [, whole, decimals = "", unit = ""] = /^(-?\d+)(?:\.(\d+))?(%?)$/.exec(value) ?? [];
        if (whole === undefined) return value;
        return `${formatValue("number", Number.parseFloat(value), { ...format, decimals: decimals.length })}${unit}`;
      },
      month: (value) => formatValue("month", value, format),
    },
  };
}

/** The page as it stands: before its words, before its first answer, and after. */
export function Page({
  answer,
  failed,
  changes,
  onChange,
  root: { colours, language },
  strings,
}: {
  answer: Answer | null;
  failed: boolean;
  changes: Changes;
  onChange(changes: Changes): void;
  root: Root;
  strings: Dictionaries;
}) {
  const t = useMemo(() => translator("fi", strings), [strings]);
  const shown = useMemo(() => answer && display(answer, language, t), [answer, language, t]);
  // Keys are no words: nothing shows until the strings are in.
  if (!strings.fi) return <div aria-busy="true" className="h-64 w-full animate-pulse bg-surface-sunken" />;
  return (
    <section className="flex flex-col gap-grid">
      <header>
        <h1 className="font-display text-2xl">{t("pages.independence")}</h1>
        <p className="text-text-muted">{t("page.intro")}</p>
      </header>
      {answer && shown ? (
        <Simulator {...{ answer, failed, changes, onChange, colours, ...shown }} />
      ) : (
        <p role="status" className={failed ? "text-bad" : "text-text-muted"}>
          {t(failed ? "page.failed" : "page.loading")}
        </p>
      )}
    </section>
  );
}
