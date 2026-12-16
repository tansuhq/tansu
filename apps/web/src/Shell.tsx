import { useTranslation } from "react-i18next";
import { FormatContext } from "./blocks/context.ts";
import type { Catalog } from "./catalog.ts";
import { buildNav } from "./nav.ts";
import { HomePage, NotFoundPage, PluginPage } from "./pages/index.tsx";
import { parseRoute } from "./routes.ts";
import { Sidebar } from "./Sidebar.tsx";
import { PluginSettingsPage, SettingsPage } from "./settings/SettingsPages.tsx";

/** The layout: the sidebar beside the content column, which keeps min-w-0 so wide content scrolls inside it. */
export function Shell({
  pathname,
  search = "",
  catalog,
  failed,
}: {
  pathname: string;
  /** The query string, which a custom page receives as `params`. */
  search?: string;
  catalog: Catalog;
  failed: boolean;
}) {
  const { t, i18n } = useTranslation();
  const route = parseRoute(pathname);
  const nodes = buildNav(catalog.nav, (key) => t(key), i18n.language);
  const format = {
    numberLocale: catalog.instance.numberLocale,
    currency: catalog.instance.baseCurrency,
    currencyExponent: catalog.instance.currencyExponent,
    language: i18n.language,
  };
  return (
    <FormatContext value={format}>
      <div lang={i18n.language} className="flex min-h-dvh flex-col bg-background font-sans text-text md:flex-row">
        <aside className="bg-surface md:w-64 md:shrink-0 md:border-e-hairline">
          <p className="px-5 pt-4 font-display text-lg">{t("app.title")}</p>
          <Sidebar nodes={nodes} pathname={pathname} failed={failed} />
        </aside>
        <main className="min-w-0 flex-1 p-card">
          {route.name === "home" ? <HomePage widgets={catalog.widgets} /> : null}
          {route.name === "settings" ? <SettingsPage settings={catalog.settings} /> : null}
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
