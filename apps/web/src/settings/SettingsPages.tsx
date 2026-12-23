import type { ConfigSchema } from "@tansuhq/sdk";
import { type MouseEvent, type ReactNode, useContext, useEffect, useReducer, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Status, useInvalidFocus } from "../a11y.tsx";
import type { SessionUser } from "../auth/client.ts";
import { FormatContext } from "../blocks/context.ts";
import type { CatalogInstance, CatalogTheme } from "../catalog.ts";
import type { NavNode } from "../nav.ts";
import { followLink } from "../routes.ts";
import { AccountSection } from "./AccountSection.tsx";
import { AppearanceSection } from "./AppearanceSection.tsx";
import { BackupsSection } from "./BackupsSection.tsx";
import {
  formEvents,
  removedFields,
  type SettingsAction,
  type SettingsState,
  settingsReducer,
  startSettings,
  submitSettings,
} from "./client.ts";
import { DiagnosticsPanel } from "./DiagnosticsPanel.tsx";
import { fieldsOf } from "./form.ts";
import { type AuthStatusState, startAuthStatus } from "./instance-auth.ts";
import { JobsPanel } from "./JobsPanel.tsx";
import { ManagePlugins } from "./ManagePlugins.tsx";
import { PluginCatalog } from "./PluginCatalog.tsx";
import { PrioritiesPanel } from "./PrioritiesPanel.tsx";
import { SettingsFields } from "./SettingsForm.tsx";
import { SidebarSection } from "./SidebarSection.tsx";
import { pickSection, type Section, sectionHref, sectionsFor } from "./sections.ts";
import { UpdatesPanel } from "./UpdatesPanel.tsx";
import { UsersSection } from "./UsersSection.tsx";

const browserFetch = (url: string, init?: RequestInit) => globalThis.fetch(url, init);

const linkClass = "flex h-control items-center px-3 text-text hover:bg-surface-sunken active:bg-surface-raised";

function Link({ href, current = false, children }: { href: string; current?: boolean; children: ReactNode }) {
  return (
    <a
      href={href}
      aria-current={current ? "page" : undefined}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => followLink(event, href)}
      className={current ? `${linkClass} bg-surface-sunken` : linkClass}
    >
      {children}
    </a>
  );
}

/** Settings → Plugins: the plugins whose settings this user may see; for admins, the catalog too. */
function PluginsSection({
  settings,
  catalog,
  instance,
}: {
  settings: readonly { plugin: string; title: string; review?: true }[];
  catalog: boolean;
  instance: CatalogInstance;
}) {
  const { t } = useTranslation();
  return (
    <>
      {settings.length === 0 ? (
        <p className="text-text-muted">{t("settings.noPlugins")}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {settings.map(({ plugin, title, review }) => (
            <li key={plugin} className="flex items-baseline gap-2">
              <Link href={`/settings/plugins/${encodeURIComponent(plugin)}`}>{t(title)}</Link>
              {review ? <span className="text-sm text-bad">{t("settings.review.badge")}</span> : null}
            </li>
          ))}
        </ul>
      )}
      {catalog ? (
        <>
          <ManagePlugins />
          <PrioritiesPanel />
          <JobsPanel instance={instance} />
          <h3 className="text-base">{t("settings.catalog.title")}</h3>
          <PluginCatalog />
        </>
      ) : null}
    </>
  );
}

/** Settings → Instance: what the admin chose at setup, read-only for now. */
function InstanceSection({ instance }: { instance: CatalogInstance }) {
  const { t, i18n } = useTranslation();
  const language = new Intl.DisplayNames([i18n.language], { type: "language" }).of(i18n.language) ?? i18n.language;
  const rows: [string, string][] = [
    ["settings.instance.currency", instance.baseCurrency],
    ["settings.instance.language", language],
    ["settings.instance.numberLocale", instance.numberLocale],
    ["settings.instance.timeZone", instance.timeZone],
  ];
  return (
    <>
      <dl className="grid max-w-xl grid-cols-[auto_1fr] gap-x-grid gap-y-2">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-text-muted">{t(label)}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-sm text-text-muted">{t("settings.instance.readOnly")}</p>
      <h3 className="text-base">{t("settings.instance.signIn")}</h3>
      <AuthStatusSection />
      <UpdatesPanel instance={instance} />
      <DiagnosticsPanel />
    </>
  );
}

/** How users sign in on this instance, as data in. */
export function AuthStatusView({ state }: { state: AuthStatusState }) {
  const { t } = useTranslation();
  if (state.phase === "loading")
    return <div aria-busy="true" className="h-control w-1/2 animate-pulse bg-surface-sunken" />;
  if (state.phase === "failed")
    return (
      <p role="alert" className="text-bad">
        {t("auth.failed")}
      </p>
    );
  const { trustedHeader, passkeys } = state.status;
  const rows: [string, string][] = [
    [
      "settings.instance.trustedHeader",
      trustedHeader
        ? t("settings.instance.trustedHeaderOn", {
            header: trustedHeader.header,
            proxies: trustedHeader.proxies.join(", "),
          })
        : t("settings.instance.trustedHeaderOff"),
    ],
    [
      "settings.instance.passkeys",
      passkeys.enabled ? t("settings.instance.passkeysOn") : t(`settings.passkeys.off.${passkeys.reason}`),
    ],
  ];
  return (
    <dl className="grid max-w-xl grid-cols-[auto_1fr] gap-x-grid gap-y-2">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-text-muted">{t(label)}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function AuthStatusSection() {
  const [state, setState] = useState<AuthStatusState>({ phase: "loading" });
  useEffect(() => startAuthStatus(browserFetch, setState), []);
  return <AuthStatusView state={state} />;
}

/**
 * Settings, at /settings or /settings/<section>: the sections the user's role
 * may open, and the chosen one (the first, at /settings).
 */
export function SettingsPage({
  section,
  userRole,
  self,
  username,
  settings,
  instance,
  nav = [],
  themes,
}: {
  /** The installed themes, for Appearance. */
  themes?: readonly CatalogTheme[] | undefined;
  section?: Section;
  /** The sidebar's tree before the user's own order, for Sidebar. */
  nav?: readonly NavNode[];
  /** The signed-in user's id, for Users. */
  self?: number;
  /** The signed-in user's name, for Account. */
  username?: string;
  userRole: SessionUser["role"];
  settings: readonly { plugin: string; title: string; review?: true }[];
  instance: CatalogInstance;
}) {
  const { t } = useTranslation();
  const visible = sectionsFor(userRole, settings.length > 0);
  const choice = pickSection(visible, section);
  let body: ReactNode;
  if (choice.show === "empty") body = <p className="text-text-muted">{t("settings.empty")}</p>;
  else if (choice.show === "forbidden")
    body = (
      <p role="alert" className="text-bad">
        {t("settings.forbidden")}
      </p>
    );
  else
    body = (
      <>
        <h2 className="text-lg">{t(`settings.section.${choice.section}`)}</h2>
        {choice.section === "plugins" ? (
          <PluginsSection settings={settings} catalog={userRole === "admin"} instance={instance} />
        ) : null}
        {choice.section === "instance" ? <InstanceSection instance={instance} /> : null}
        {choice.section === "users" ? <UsersSection self={self ?? 0} /> : null}
        {choice.section === "sidebar" ? <SidebarSection nodes={nav} /> : null}
        {choice.section === "account" ? <AccountSection username={username ?? ""} /> : null}
        {choice.section === "appearance" ? <AppearanceSection themes={themes} /> : null}
        {choice.section === "backups" ? <BackupsSection instance={instance} /> : null}
      </>
    );
  return (
    <section className="flex flex-col gap-grid">
      <h1 className="font-display text-2xl">{t("settings.title")}</h1>
      {visible.length > 0 ? (
        <nav aria-label={t("settings.sections")}>
          <ul className="flex flex-wrap gap-1">
            {visible.map((item) => (
              <li key={item}>
                <Link href={sectionHref(item)} current={choice.show === "section" && choice.section === item}>
                  {t(`settings.section.${item}`)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
      {body}
    </section>
  );
}

const NO_ERRORS = {};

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
  const form = useRef<HTMLFormElement>(null);
  const sent = useInvalidFocus(form, state.phase === "loading" || state.phase === "failed" ? NO_ERRORS : state.errors);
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
      <form
        ref={form}
        noValidate
        className="flex max-w-xl flex-col gap-grid"
        onSubmit={(event) => {
          sent();
          events.onSubmit(event);
        }}
      >
        <ReviewNotice schema={state.schema} review={state.review} />
        <SettingsFields
          fields={fieldsOf(state.schema, (key) => t(key), "", state.secrets)}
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
          <Status className="text-sm text-text-muted">{state.phase === "saved" ? t("settings.saved") : null}</Status>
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

/** Stored settings the plugin's update made invalid: they read as defaults until this form is saved. */
function ReviewNotice({ schema, review }: { schema: ConfigSchema; review: Readonly<Record<string, string>> }) {
  const { t } = useTranslation();
  if (Object.keys(review).length === 0) return null;
  const removed = removedFields(schema, review);
  return (
    <section role="status" className="flex flex-col gap-1 border-hairline p-3 text-sm">
      <p className="text-bad">{t("settings.review.notice")}</p>
      {removed.length > 0 ? (
        <p className="text-text-muted">{t("settings.review.removed", { fields: removed.join(", ") })}</p>
      ) : null}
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
