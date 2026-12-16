import { useTranslation } from "react-i18next";
import type { Catalog } from "./catalog.ts";
import { buildNav } from "./nav.ts";
import { HomePage, NotFoundPage, PluginPage, SettingsPage } from "./pages/index.tsx";
import { parseRoute } from "./routes.ts";
import { Sidebar } from "./Sidebar.tsx";

/** The layout: the sidebar beside the content column, which keeps min-w-0 so wide content scrolls inside it. */
export function Shell({ pathname, catalog, failed }: { pathname: string; catalog: Catalog; failed: boolean }) {
  const { t, i18n } = useTranslation();
  const route = parseRoute(pathname);
  const nodes = buildNav(catalog.nav, (key) => t(key), i18n.language);
  return (
    <div lang={i18n.language} className="flex min-h-dvh flex-col bg-background font-sans text-text md:flex-row">
      <aside className="bg-surface md:w-64 md:shrink-0 md:border-e-hairline">
        <p className="px-5 pt-4 font-display text-lg">{t("app.title")}</p>
        <Sidebar nodes={nodes} pathname={pathname} failed={failed} />
      </aside>
      <main className="min-w-0 flex-1 p-card">
        {route.name === "home" ? <HomePage /> : null}
        {route.name === "settings" ? <SettingsPage /> : null}
        {route.name === "page" ? <PluginPage catalog={catalog} plugin={route.plugin} page={route.page} /> : null}
        {route.name === "not-found" ? <NotFoundPage /> : null}
      </main>
    </div>
  );
}
