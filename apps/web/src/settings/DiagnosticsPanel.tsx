import { useState } from "react";
import { useTranslation } from "react-i18next";
import { type DiagnosticsState, diagnosticsHref, showDiagnostics } from "./diagnostics.ts";

const browserFetch = (url: string, init?: RequestInit) => globalThis.fetch(url, init);

const BUTTON =
  "h-control border-hairline px-3 text-text pressable hover:bg-surface-sunken active:opacity-80 disabled:opacity-50";

/** The bundle as data in: what it leaves out, then the text itself, then the link that saves it. */
export function DiagnosticsView({ state, onShow }: { state: DiagnosticsState; onShow: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <p className="max-w-xl text-text-muted">{t("settings.diagnostics.intro")}</p>
      <div>
        <button type="button" onClick={onShow} disabled={state.phase === "loading"} className={BUTTON}>
          {t("settings.diagnostics.show")}
        </button>
      </div>
      {state.phase === "failed" ? (
        <p role="alert" className="text-bad">
          {t("settings.diagnostics.failed")}
        </p>
      ) : null}
      {state.phase === "ready" ? (
        <>
          <section aria-label={t("settings.diagnostics.content")} className="max-w-3xl">
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: the keyboard scrolls a box only if it can hold the focus */}
            <pre tabIndex={0} className="max-h-96 overflow-auto bg-surface-sunken p-2 text-xs">
              {state.text}
            </pre>
          </section>
          <p>
            <a href={diagnosticsHref(state.text)} download={state.fileName} className="underline">
              {t("settings.diagnostics.download")}
            </a>
          </p>
        </>
      ) : null}
    </>
  );
}

/** Settings → Instance → Diagnostics. */
export function DiagnosticsPanel() {
  const { t } = useTranslation();
  const [state, setState] = useState<DiagnosticsState>({ phase: "idle" });
  return (
    <>
      <h3 className="text-base">{t("settings.diagnostics.title")}</h3>
      <DiagnosticsView state={state} onShow={() => showDiagnostics(browserFetch, setState)} />
    </>
  );
}
