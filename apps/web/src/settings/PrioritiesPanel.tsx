import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { moved, type PrioritiesState, saveOrder, startPriorities } from "./priorities.ts";

const browserFetch = (url: string, init?: RequestInit) => globalThis.fetch(url, init);
const TOOL =
  "h-control min-w-control border-hairline bg-surface px-2 text-sm text-text hover:bg-surface-raised active:opacity-80 disabled:opacity-30";

/** Each contract's providers in order, as data in; nothing while no contract has two. */
export function PrioritiesView({
  state,
  onOrder,
}: {
  state: PrioritiesState;
  onOrder: (contract: string, order: string[]) => void;
}) {
  const { t } = useTranslation();
  if (state.list.length === 0) return null;
  return (
    <>
      <h3 className="text-base">{t("settings.priorities.title")}</h3>
      <p className="max-w-prose text-sm text-text-muted">{t("settings.priorities.help")}</p>
      {state.list.map(({ contract, providers }) => (
        <ol key={contract} aria-label={contract} className="flex max-w-prose flex-col gap-1">
          <li className="text-sm text-text-muted">{contract}</li>
          {providers.map((plugin, index) => (
            <li key={plugin} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{plugin}</span>
              {([-1, 1] as const).map((delta) => (
                <button
                  key={delta}
                  type="button"
                  className={TOOL}
                  disabled={state.busy || index + delta < 0 || index + delta >= providers.length}
                  aria-label={t(delta < 0 ? "settings.priorities.up" : "settings.priorities.down", { plugin })}
                  onClick={() => onOrder(contract, moved(providers, index, delta))}
                >
                  {delta < 0 ? "↑" : "↓"}
                </button>
              ))}
            </li>
          ))}
        </ol>
      ))}
      {state.failed ? (
        <p role="alert" className="text-sm text-bad">
          {t("settings.priorities.failed")}
        </p>
      ) : null}
    </>
  );
}

/** Settings → Plugins → Who answers first. */
export function PrioritiesPanel() {
  const [state, setState] = useState<PrioritiesState>({ list: [], busy: false, failed: false });
  useEffect(() => startPriorities(browserFetch, setState), []);
  return (
    <PrioritiesView
      state={state}
      onOrder={(contract, order) => void saveOrder(browserFetch, state, contract, order, setState)}
    />
  );
}
