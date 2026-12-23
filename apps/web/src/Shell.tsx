import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { usePageFocus, usePageTitle } from "./a11y.tsx";
import type { SessionUser } from "./auth/client.ts";
import { FormatContext } from "./blocks/context.ts";
import { type Catalog, EMPTY_CATALOG } from "./catalog.ts";
import { HomePage } from "./home/HomePage.tsx";
import { NavMenu } from "./NavMenu.tsx";
import { arrangeNav, buildNav } from "./nav.ts";
import { navPrefs, useNavPrefs } from "./nav-prefs.ts";
import { NotFoundPage, PluginPage } from "./pages/index.tsx";
import { parseRoute, type Route } from "./routes.ts";
import { Sidebar } from "./Sidebar.tsx";
import { SafeModeBanner } from "./safe-mode/SafeModeBanner.tsx";
import { PluginSettingsPage, SettingsPage } from "./settings/SettingsPages.tsx";
import { resolveTheme, showTheme, themeChoices, themePref, useThemePref } from "./theme.ts";

/** Who is signed in, and the way out. */
export function Account({ user, signOut }: { user: SessionUser; signOut: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center justify-between gap-2 px-5 py-2">
      <span className="text-sm text-text-muted">{user.username}</span>
      <button type="button" onClick={signOut} className="text-sm text-text underline hover:text-text-muted">
        {t("auth.logout")}
      </button>
    </div>
  );
}

/** What the page at `route` is called, as an i18n key; null while the catalog that names it is on its way. */
export function titleKey(route: Route, catalog: Catalog): string | null {
  const missing = catalog === EMPTY_CATALOG ? null : "notFound.title";
  switch (route.name) {
    case "home":
      return "home.title";
    case "settings":
      return "settings.title";
    case "settings-section":
      return `settings.section.${route.section}`;
    case "plugin-settings":
      return catalog.settings.find((entry) => entry.plugin === route.plugin)?.title ?? missing;
    case "page":
      return catalog.pages.find((entry) => entry.plugin === route.plugin && entry.id === route.page)?.title ?? missing;
    default:
      return "notFound.title";
  }
}

/** The layout: the sidebar beside the content column (above it on a small screen, behind a menu button), which keeps min-w-0 so wide content scrolls inside it. */
export function Shell({
  pathname,
  search = "",
  catalog,
  failed,
  user,
  signOut,
}: {
  pathname: string;
  /** The query string, which a custom page receives as `params`. */
  search?: string;
  catalog: Catalog;
  failed: boolean;
  /** The signed-in user, named beside the logout button. */
  user?: SessionUser;
  signOut?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const route = parseRoute(pathname);
  const { prefs } = useNavPrefs();
  // Each signed-in user's own sidebar: read again when the user changes.
  const userId = user?.id;
  useEffect(() => {
    if (userId === undefined) return;
    void navPrefs.load();
    void themePref.load();
  }, [userId]);
  // The user's theme, applied whenever the choice or the installed themes change.
  const theme = resolveTheme(useThemePref().prefs, themeChoices(catalog.themes));
  useEffect(() => void showTheme(theme), [theme]);
  const built = buildNav(catalog.nav, (key) => t(key), i18n.language);
  const nodes = arrangeNav(built, prefs).shown;
  const key = titleKey(route, catalog);
  const title = key ? t(key) : "";
  usePageTitle(title);
  const main = useRef<HTMLElement>(null);
  usePageFocus(main, pathname);
  // Until the catalog is here, nobody knows whether a plugin's page exists.
  const waiting = key === null && !failed;
  const format = {
    numberLocale: catalog.instance.numberLocale,
    currency: catalog.instance.baseCurrency,
    currencyExponent: catalog.instance.currencyExponent,
    language: i18n.language,
    timeZone: catalog.instance.timeZone,
  };
  return (
    <FormatContext value={format}>
      <div lang={i18n.language} className="flex min-h-dvh flex-col bg-background font-sans text-text md:flex-row">
        <a
          href="#content"
          className="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:bg-surface-raised focus:p-3 focus:underline hover:text-text-muted active:opacity-80"
        >
          {t("nav.skip")}
        </a>
        <aside className="bg-surface md:w-64 md:shrink-0 md:border-e-hairline">
          <NavMenu>
            <Sidebar nodes={nodes} pathname={pathname} failed={failed} />
            {user && signOut ? <Account user={user} signOut={signOut} /> : null}
          </NavMenu>
        </aside>
        <main
          ref={main}
          id="content"
          tabIndex={-1}
          aria-label={title || undefined}
          className="min-w-0 flex-1 p-card outline-none"
        >
          <SafeModeBanner admin={user?.role === "admin"} />
          {route.name === "home" ? <HomePage catalog={catalog} /> : null}
          {route.name === "settings" || route.name === "settings-section" ? (
            <SettingsPage
              {...(route.name === "settings-section" ? { section: route.section } : {})}
              userRole={user?.role ?? "viewer"}
              {...(user ? { self: user.id, username: user.username } : {})}
              settings={catalog.settings}
              instance={catalog.instance}
              nav={built}
              themes={catalog.themes}
            />
          ) : null}
          {waiting ? <div aria-busy="true" className="h-control w-1/2 animate-pulse bg-surface-sunken" /> : null}
          {route.name === "plugin-settings" && !waiting ? (
            catalog.settings.some((entry) => entry.plugin === route.plugin) ? (
              <PluginSettingsPage key={route.plugin} plugin={route.plugin} title={`${route.plugin}:name`} />
            ) : (
              <NotFoundPage />
            )
          ) : null}
          {route.name === "page" && !waiting ? (
            <PluginPage catalog={catalog} plugin={route.plugin} page={route.page} search={search} />
          ) : null}
          {route.name === "not-found" ? <NotFoundPage /> : null}
        </main>
      </div>
    </FormatContext>
  );
}
