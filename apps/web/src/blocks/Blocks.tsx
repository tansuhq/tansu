import { formatValue } from "@tansuhq/ui";
import { type BlockSpec, dataUrl, type KpiData, KpiDataSchema, type KpiSpec, type PageSpec } from "@tansuhq/ui/spec";
import { type ReactNode, useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { FormatContext, useScope } from "./context.ts";
import { type BlockView, blockView, type Outcome, startLoad } from "./data.ts";
import { GRID, spanClass } from "./grid.ts";
import { DELTA_CLASS, kpiDelta } from "./kpi.ts";

/** A block's card: its title, then the content or the state that stands in for it. */
export function BlockFrame<T>({
  title,
  view,
  empty,
  children,
}: {
  title: string;
  view: BlockView<T>;
  empty?: string | undefined;
  children: (data: T) => ReactNode;
}) {
  const { t } = useTranslation();
  let body: ReactNode;
  switch (view.state) {
    case "loading":
      body = <div aria-busy="true" className="h-control w-1/2 animate-pulse bg-surface-sunken" />;
      break;
    case "error":
      body = <p className="text-sm text-bad">{t("blocks.error")}</p>;
      break;
    case "unavailable":
      body = <p className="text-sm text-text-muted">{t(view.key)}</p>;
      break;
    case "empty":
      body = <p className="text-sm text-text-muted">{t(empty ?? "blocks.empty")}</p>;
      break;
    default:
      body = children(view.data);
  }
  return (
    <section className="flex h-full flex-col gap-2 border-token bg-surface p-card">
      <h2 className="text-sm text-text-muted">{t(title)}</h2>
      {body}
    </section>
  );
}

export function KpiView({ spec, view }: { spec: KpiSpec; view: BlockView<KpiData> }) {
  const { t } = useTranslation();
  const format = useContext(FormatContext);
  const options = { ...format, ...(spec.decimals === undefined ? {} : { decimals: spec.decimals }) };
  return (
    <BlockFrame title={spec.title} view={view} empty={spec.empty}>
      {(data) => {
        const delta = kpiDelta(spec, data, options);
        return (
          <>
            <p className="font-display text-3xl tabular">{formatValue(spec.format, data.value, options)}</p>
            {delta || spec.caption ? (
              <p className="text-sm">
                {delta ? <span className={`tabular ${DELTA_CLASS[delta.role]}`}>{delta.text}</span> : null}
                {delta && spec.caption ? " " : null}
                {spec.caption ? <span className="text-text-muted">{t(spec.caption)}</span> : null}
              </p>
            ) : null}
          </>
        );
      }}
    </BlockFrame>
  );
}

const kpiEmpty = (data: KpiData) => data.value === null;

/** Loads a block's data from its own plugin's API and tracks the outcome. */
function useOutcome(plugin: string, binding: KpiSpec["data"]): Outcome {
  const scope = useScope();
  const [outcome, setOutcome] = useState<Outcome>({ status: "loading" });
  let url: string | null = null;
  try {
    url = dataUrl(plugin, binding);
  } catch {
    // The server validated the spec; a path that still fails shows the error state.
  }
  useEffect(() => (url ? startLoad(scope, url, setOutcome) : undefined), [scope, url]);
  return url ? outcome : { status: "failed" };
}

function KpiBlock({ plugin, spec }: { plugin: string; spec: KpiSpec }) {
  const outcome = useOutcome(plugin, spec.data);
  return <KpiView spec={spec} view={blockView(outcome, KpiDataSchema, kpiEmpty)} />;
}

/** Any block of spec v1; `chart`, `table` and `form` join in M2-15. */
export function Block({ plugin, spec }: { plugin: string; spec: BlockSpec }) {
  return <KpiBlock plugin={plugin} spec={spec} />;
}

/** A declarative page: its title and a 12-column grid of blocks, inside the page's data scope. */
export function PageView({ plugin, spec }: { plugin: string; spec: PageSpec }) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-grid">
      <h1 className="font-display text-2xl">{t(spec.title)}</h1>
      <div className={GRID}>
        {spec.blocks.map(({ block, span }, index) => (
          // Blocks have no id of their own; their position in the file is stable.
          // biome-ignore lint/suspicious/noArrayIndexKey: see above.
          <div key={index} className={spanClass(span)}>
            <Block plugin={plugin} spec={block} />
          </div>
        ))}
      </div>
    </section>
  );
}
