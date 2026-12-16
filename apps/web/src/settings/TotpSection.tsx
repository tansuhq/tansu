import { useEffect, useReducer } from "react";
import { useTranslation } from "react-i18next";
import {
  qrModules,
  startTotpStatus,
  type TotpEvents,
  type TotpState,
  totpEvents,
  totpHandlers,
  totpReducer,
} from "../auth/totp.ts";

const CONTROL = "h-control border-hairline bg-surface px-2 text-base text-text";
const BUTTON = "h-control px-3 text-text underline hover:text-text-muted active:opacity-80 disabled:opacity-50";
const PRIMARY =
  "h-control bg-primary px-4 text-primary-text pressable hover:opacity-90 active:opacity-80 disabled:opacity-50";

const browserFetch = (url: string, init?: RequestInit) => globalThis.fetch(url, init);

/** A QR code as SVG squares in the text colour on the surface: tokens only, no colour values. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const modules = qrModules(text);
  const size = modules.length;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="h-48 w-48 bg-surface text-text"
    >
      {modules.flatMap((row, y) =>
        row.map((dark, x) =>
          // biome-ignore lint/suspicious/noArrayIndexKey: the grid never reorders
          dark ? <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill="currentColor" /> : null,
        ),
      )}
    </svg>
  );
}

function Refusal({ code }: { code: string | undefined }) {
  const { t } = useTranslation();
  return code ? (
    <p role="alert" className="text-sm text-bad">
      {t(`settings.totp.errors.${code}`, { defaultValue: t("auth.failed") })}
    </p>
  ) : null;
}

/** Settings → Account's TOTP block, as data in and events out. */
export function TotpView({ state, events }: { state: TotpState; events: TotpEvents }) {
  const { t } = useTranslation();
  const on = totpHandlers(events);
  switch (state.phase) {
    case "loading":
      return <div aria-busy="true" className="h-control w-1/2 animate-pulse bg-surface-sunken" />;
    case "failed":
      return <Refusal code={state.code} />;
    case "off":
      return (
        <div className="flex flex-col items-start gap-grid">
          <p className="text-text-muted">{t("settings.totp.off")}</p>
          <button type="button" disabled={state.busy} onClick={events.onStart} className={PRIMARY}>
            {t("settings.totp.turnOn")}
          </button>
          <Refusal code={state.code} />
        </div>
      );
    case "enrolling":
      return (
        <div className="flex flex-col items-start gap-grid">
          <p>{t("settings.totp.scan")}</p>
          <QrCode text={state.enrolment.uri} label={t("settings.totp.qr")} />
          <p className="text-sm text-text-muted">
            {t("settings.totp.manual")} <code className="font-mono">{state.enrolment.secret}</code>
          </p>
          <form onSubmit={on.confirm} className="flex flex-wrap items-end gap-grid">
            <label className="flex flex-col gap-1">
              <span className="text-sm text-text-muted">{t("settings.totp.code")}</span>
              <input
                name="totp-code"
                value={state.input}
                onChange={on.input}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                disabled={state.busy}
                className={CONTROL}
              />
            </label>
            <button type="submit" disabled={state.busy} className={PRIMARY}>
              {t("settings.totp.confirm")}
            </button>
            <button type="button" disabled={state.busy} onClick={events.onCancel} className={BUTTON}>
              {t("settings.totp.cancel")}
            </button>
          </form>
          <Refusal code={state.code} />
        </div>
      );
    case "codes":
      return (
        <div className="flex flex-col items-start gap-grid">
          <p role="status">{t("settings.totp.codesIntro")}</p>
          <ul className="grid grid-cols-2 gap-x-grid gap-y-1 font-mono">
            {state.recoveryCodes.map((code) => (
              <li key={code}>{code}</li>
            ))}
          </ul>
          <button type="button" onClick={events.onDone} className={PRIMARY}>
            {t("settings.totp.saved")}
          </button>
        </div>
      );
    case "on":
      return (
        <div className="flex flex-col items-start gap-grid">
          <p>{t("settings.totp.on", { count: state.recoveryCodesLeft })}</p>
          <form onSubmit={on.disable} className="flex flex-wrap items-end gap-grid">
            <label className="flex flex-col gap-1">
              <span className="text-sm text-text-muted">{t("settings.totp.codeToTurnOff")}</span>
              <input
                name="totp-off-code"
                value={state.input}
                onChange={on.input}
                autoComplete="one-time-code"
                maxLength={64}
                disabled={state.busy}
                className={CONTROL}
              />
            </label>
            <button type="submit" disabled={state.busy} className={BUTTON}>
              {t("settings.totp.turnOff")}
            </button>
          </form>
          <Refusal code={state.code} />
        </div>
      );
  }
}

/** Loads the TOTP status and wires the block. */
export function TotpSection() {
  const [state, dispatch] = useReducer(totpReducer, { phase: "loading" });
  useEffect(() => startTotpStatus(browserFetch, dispatch), []);
  return <TotpView state={state} events={totpEvents(state, dispatch, browserFetch)} />;
}
