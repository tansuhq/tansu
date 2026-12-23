import { useEffect, useReducer } from "react";
import { useTranslation } from "react-i18next";
import {
  type ApiToken,
  startTokens,
  TOKEN_DAYS,
  type TokensHandlers,
  type TokensState,
  tokensHandlers,
  tokensReducer,
} from "../auth/api-tokens.ts";

const CONTROL = "h-control border-hairline bg-surface px-2 text-base text-text";
const BUTTON = "h-control px-3 text-text underline hover:text-text-muted active:opacity-80 disabled:opacity-50";
const PRIMARY =
  "h-control bg-primary px-4 text-primary-text pressable hover:opacity-90 active:opacity-80 disabled:opacity-50";

const browserFetch = (url: string, init?: RequestInit) => globalThis.fetch(url, init);

function TokenRow({ token, now, busy, on }: { token: ApiToken; now: Date; busy: boolean; on: TokensHandlers }) {
  const { t, i18n } = useTranslation();
  const format = new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium" });
  const said = (key: string, at: string) => t(`settings.tokens.${key}`, { date: format.format(new Date(at)) });
  const expired = token.expiresAt !== null && Date.parse(token.expiresAt) <= now.getTime();
  return (
    <li className="flex flex-wrap items-center gap-2 border-t-hairline py-1">
      <span>{token.name}</span>
      <span className="text-sm text-text-muted">
        {[
          said("created", token.createdAt),
          token.lastUsedAt ? said("used", token.lastUsedAt) : t("settings.tokens.neverUsed"),
          token.expiresAt ? said(expired ? "expired" : "expires", token.expiresAt) : t("settings.tokens.noExpiry"),
        ].join(" · ")}
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={on.revoke(token.id)}
        aria-label={t("settings.tokens.revokeNamed", { name: token.name })}
        className={BUTTON}
      >
        {t("settings.tokens.revoke")}
      </button>
    </li>
  );
}

/** Settings → Account's tokens for AI assistants, as data in and handlers out. */
export function TokensView({ state, on, now }: { state: TokensState; on: TokensHandlers; now: Date }) {
  const { t } = useTranslation();
  if (state.phase === "loading")
    return <div aria-busy="true" className="h-control w-1/2 animate-pulse bg-surface-sunken" />;
  const refusal = (code: string | undefined) =>
    code ? (
      <p role="alert" className="text-sm text-bad">
        {t(`settings.tokens.errors.${code}`, { defaultValue: t("auth.failed") })}
      </p>
    ) : null;
  if (state.phase === "failed") return refusal(state.code);
  return (
    <div className="flex flex-col gap-grid">
      {state.fresh ? (
        <div className="flex max-w-4xl flex-col items-start gap-2 border-hairline p-2">
          <p role="status">{t("settings.tokens.once", { name: state.fresh.name })}</p>
          <code className="select-all break-all font-mono">{state.fresh.token}</code>
          <button type="button" onClick={on.copied} className={PRIMARY}>
            {t("settings.tokens.saved")}
          </button>
        </div>
      ) : null}
      {state.tokens.length === 0 ? (
        <p className="text-text-muted">{t("settings.tokens.none")}</p>
      ) : (
        <ul className="flex max-w-4xl flex-col">
          {state.tokens.map((token) => (
            <TokenRow key={token.id} token={token} now={now} busy={state.busy} on={on} />
          ))}
        </ul>
      )}
      <form onSubmit={on.create} className="flex flex-wrap items-end gap-grid">
        <label className="flex flex-col gap-1">
          <span className="text-sm text-text-muted">{t("settings.tokens.name")}</span>
          <input
            name="new-token"
            value={state.name}
            onChange={on.name}
            maxLength={64}
            placeholder={t("settings.tokens.namePlaceholder")}
            disabled={state.busy}
            className={CONTROL}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-sm text-text-muted">{t("settings.tokens.days")}</span>
          <select
            name="token-days"
            value={String(state.days)}
            onChange={on.days}
            disabled={state.busy}
            className={CONTROL}
          >
            {TOKEN_DAYS.map(({ days, label }) => (
              <option key={label} value={String(days)}>
                {t(`settings.tokens.${label}`)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={state.busy} className={PRIMARY}>
          {t(state.busy ? "settings.tokens.creating" : "settings.tokens.create")}
        </button>
      </form>
      {refusal(state.code)}
    </div>
  );
}

/** Loads the tokens and wires the block. */
export function TokensSection() {
  const [state, dispatch] = useReducer(tokensReducer, { phase: "loading" });
  useEffect(() => startTokens(browserFetch, dispatch), []);
  return <TokensView state={state} on={tokensHandlers(state, dispatch, browserFetch)} now={new Date()} />;
}
