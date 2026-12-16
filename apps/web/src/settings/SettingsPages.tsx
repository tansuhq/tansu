import { type MouseEvent, type ReactNode, useContext, useEffect, useReducer } from "react";
import { useTranslation } from "react-i18next";
import { FormatContext } from "../blocks/context.ts";
import { followLink } from "../routes.ts";
import {
  formEvents,
  type SettingsAction,
  type SettingsState,
  settingsReducer,
  startSettings,
  submitSettings,
} from "./client.ts";
import { fieldsOf } from "./form.ts";
import { SettingsFields } from "./SettingsForm.tsx";

const browserFetch = (url: string, init?: RequestInit) => globalThis.fetch(url, init);

/** Settings: for now, the plugins whose settings this user may see. */
export function SettingsPage({ settings }: { settings: readonly { plugin: string; title: string }[] }) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-grid">
      <h1 className="font-display text-2xl">{t("settings.title")}</h1>
      {settings.length === 0 ? (
        <p className="text-text-muted">{t("settings.empty")}</p>
      ) : (
        <>
          <h2 className="text-lg">{t("settings.plugins")}</h2>
          <ul className="flex flex-col gap-1">
            {settings.map(({ plugin, title }) => {
              const href = `/settings/plugins/${encodeURIComponent(plugin)}`;
              return (
                <li key={plugin}>
                  <a
                    href={href}
                    onClick={(event: MouseEvent<HTMLAnchorElement>) => followLink(event, href)}
                    className="flex h-control items-center px-3 text-text hover:bg-surface-sunken active:bg-surface-raised"
                  >
                    {t(title)}
                  </a>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

/** The form for one plugin's settings, as the page holds it at `state`. Pure. */
export function PluginSettingsView({
  title,
  state,
  dispatch,
}: {
  title: string;
  state: SettingsState;
  dispatch: (action: SettingsAction) => void;
}) {
  const { t } = useTranslation();
  const events = formEvents(dispatch);
  let body: ReactNode;
  if (state.phase === "loading")
    body = <div aria-busy="true" className="h-control w-1/2 animate-pulse bg-surface-sunken" />;
  else if (state.phase === "failed")
    body = (
      <p role="alert" className="text-bad">
        {state.message}
      </p>
    );
  else
    body = (
      <form noValidate className="flex max-w-xl flex-col gap-grid" onSubmit={events.onSubmit}>
        <SettingsFields
          fields={fieldsOf(state.schema, (key) => t(key))}
          values={state.values}
          errors={state.errors}
          onChange={events.onChange}
        />
        {state.message ? (
          <p role="alert" className="text-sm text-bad">
            {state.message}
          </p>
        ) : null}
        <div className="flex items-center gap-grid">
          <button
            type="submit"
            disabled={state.phase === "saving"}
            className="h-control bg-primary px-4 text-primary-text pressable hover:opacity-90 active:opacity-80 disabled:opacity-50"
          >
            {t(state.phase === "saving" ? "settings.saving" : "settings.save")}
          </button>
          {state.phase === "saved" ? (
            <p role="status" className="text-sm text-text-muted">
              {t("settings.saved")}
            </p>
          ) : null}
        </div>
      </form>
    );
  return (
    <section className="flex flex-col gap-grid">
      <h1 className="font-display text-2xl">{t(title)}</h1>
      {body}
    </section>
  );
}

/** Settings → Plugins → name: loads the plugin's settings, then saves them on submit. */
export function PluginSettingsPage({ plugin, title }: { plugin: string; title: string }) {
  const exponent = useContext(FormatContext).currencyExponent;
  const [state, dispatch] = useReducer(settingsReducer, { phase: "loading" });
  useEffect(() => startSettings(browserFetch, plugin, exponent, dispatch), [plugin, exponent]);
  useEffect(() => {
    if (state.phase === "saving") void submitSettings(browserFetch, plugin, state, exponent, dispatch);
  }, [state, plugin, exponent]);
  return <PluginSettingsView title={title} state={state} dispatch={dispatch} />;
}
