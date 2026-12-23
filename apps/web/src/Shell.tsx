import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { SessionUser } from "./auth/client.ts";
import { FormatContext } from "./blocks/context.ts";
import type { Catalog } from "./catalog.ts";
import { HomePage } from "./home/HomePage.tsx";
import { NavMenu } from "./NavMenu.tsx";
import { arrangeNav, buildNav } from "./nav.ts";
import { navPrefs, useNavPrefs } from "./nav-prefs.ts";
import { NotFoundPage, PluginPage } from "./pages/index.tsx";
import { parseRoute } from "./routes.ts";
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
        <aside className="bg-surface md:w-64 md:shrink-0 md:border-e-hairline">
          <NavMenu>
            <Sidebar nodes={nodes} pathname={pathname} failed={failed} />
            {user && signOut ? <Account user={user} signOut={signOut} /> : null}
          </NavMenu>
        </aside>
        <main className="min-w-0 flex-1 p-card">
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
          {route.name === "plugin-settings" ? (
            catalog.settings.some((entry) => entry.plugin === route.plugin) ? (
              <PluginSettingsPage key={route.plugin} plugin={route.plugin} title={`${route.plugin}:name`} />
            ) : (
              <NotFoundPage />
            )
          ) : null}
          {route.name === "page" ? (
            <PluginPage catalog={catalog} plugin={route.plugin} page={route.page} search={search} />
          ) : null}
          {route.name === "not-found" ? <NotFoundPage /> : null}
        </main>
      </div>
    </FormatContext>
  );
}
