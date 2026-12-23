import { useEffect, useReducer, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type PasskeysEvents,
  type PasskeysState,
  passkeysEvents,
  passkeysHandlers,
  passkeysReducer,
  startPasskeys,
  type WebAuthn,
} from "../auth/passkeys.ts";
import { browserWebAuthn } from "../auth/webauthn.ts";
import { PasswordSection } from "./PasswordSection.tsx";
import { TokensSection } from "./TokensSection.tsx";
import { TotpSection } from "./TotpSection.tsx";

const CONTROL = "h-control border-hairline bg-surface px-2 text-base text-text";
const BUTTON = "h-control px-3 text-text underline hover:text-text-muted active:opacity-80 disabled:opacity-50";
const PRIMARY =
  "h-control bg-primary px-4 text-primary-text pressable hover:opacity-90 active:opacity-80 disabled:opacity-50";

const browserFetch = (url: string, init?: RequestInit) => globalThis.fetch(url, init);

/** Settings → Account's passkeys, as data in and events out. */
export function PasskeysView({ state, events }: { state: PasskeysState; events: PasskeysEvents }) {
  const { t, i18n } = useTranslation();
  const on = passkeysHandlers(events);
  if (state.phase === "loading")
    return <div aria-busy="true" className="h-control w-1/2 animate-pulse bg-surface-sunken" />;
  if (state.phase === "off") return <p className="text-text-muted">{t(`settings.passkeys.off.${state.reason}`)}</p>;
  if (state.phase === "failed")
    return (
      <p role="alert" className="text-bad">
        {t(`settings.passkeys.errors.${state.code}`, { defaultValue: t("auth.failed") })}
      </p>
    );
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium" });
  return (
    <div className="flex flex-col gap-grid">
      {state.passkeys.length === 0 ? (
        <p className="text-text-muted">{t("settings.passkeys.none")}</p>
      ) : (
        <ul className="flex max-w-4xl flex-col">
          {state.passkeys.map((passkey) => (
            <li key={passkey.id} className="flex flex-wrap items-center gap-2 border-t-hairline py-1">
              <form onSubmit={on.rename(passkey)} className="flex items-center gap-2">
                <input
                  name="name"
                  aria-label={t("settings.passkeys.nameOf", { name: passkey.name })}
                  defaultValue={passkey.name}
                  maxLength={64}
                  disabled={state.busy}
                  className={CONTROL}
                />
                <button type="submit" disabled={state.busy} className={BUTTON}>
                  {t("settings.passkeys.rename")}
                </button>
              </form>
              <span className="text-sm text-text-muted">
                {t("settings.passkeys.added", { date: date.format(new Date(passkey.createdAt)) })}
                {passkey.lastUsedAt
                  ? ` · ${t("settings.passkeys.used", { date: date.format(new Date(passkey.lastUsedAt)) })}`
                  : ""}
              </span>
              <button type="button" disabled={state.busy} onClick={on.remove(passkey)} className={BUTTON}>
                {t("settings.passkeys.remove")}
              </button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={on.add} className="flex flex-wrap items-end gap-grid">
        <label className="flex flex-col gap-1">
          <span className="text-sm text-text-muted">{t("settings.passkeys.name")}</span>
          <input
            name="new-passkey"
            value={state.name}
            onChange={on.name}
            maxLength={64}
            placeholder={t("settings.passkeys.namePlaceholder")}
            disabled={state.busy}
            className={CONTROL}
          />
        </label>
        <button type="submit" disabled={state.busy} className={PRIMARY}>
          {t(state.busy ? "settings.passkeys.adding" : "settings.passkeys.add")}
        </button>
      </form>
      {state.code ? (
        <p role="alert" className="text-sm text-bad">
          {t(`settings.passkeys.errors.${state.code}`, { defaultValue: t("auth.failed") })}
        </p>
      ) : null}
    </div>
  );
}

/** Settings → Account: who is signed in, how they sign in, and their assistants' tokens. */
export function AccountSection({ username, webauthn = browserWebAuthn }: { username: string; webauthn?: WebAuthn }) {
  const { t } = useTranslation();
  const [state, dispatch] = useReducer(passkeysReducer, { phase: "loading" });
  // A new password revokes the tokens: the list is read again.
  const [changes, setChanges] = useState(0);
  useEffect(() => startPasskeys(browserFetch, webauthn, dispatch), [webauthn]);
  return (
    <>
      <p>{t("settings.account.signedInAs", { name: username })}</p>
      <h3 className="text-base">{t("settings.password.title")}</h3>
      <p className="text-sm text-text-muted">{t("settings.password.intro")}</p>
      <PasswordSection username={username} changed={() => setChanges((count) => count + 1)} />
      <h3 className="text-base">{t("settings.passkeys.title")}</h3>
      <p className="text-sm text-text-muted">{t("settings.passkeys.intro")}</p>
      <PasskeysView state={state} events={passkeysEvents(state, dispatch, browserFetch, webauthn)} />
      <h3 className="text-base">{t("settings.totp.title")}</h3>
      <p className="text-sm text-text-muted">{t("settings.totp.intro")}</p>
      <TotpSection />
      <h3 className="text-base">{t("settings.tokens.title")}</h3>
      <p className="text-sm text-text-muted">{t("settings.tokens.intro")}</p>
      <TokensSection key={changes} />
    </>
  );
}
