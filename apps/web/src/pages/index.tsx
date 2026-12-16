import type { MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import type { Catalog } from "../catalog.ts";
import { followLink } from "../routes.ts";

// The shell's pages. Pages are the only components that fetch (ADR 0009);
// these have nothing to fetch yet: widgets, declarative specs and settings
// forms arrive with their slices.

export function HomePage() {
  const { t } = useTranslation();
  return (
    <section>
      <h1 className="font-display text-2xl">{t("home.title")}</h1>
      <p className="text-text-muted">{t("home.empty")}</p>
    </section>
  );
}

export function SettingsPage() {
  const { t } = useTranslation();
  return (
    <section>
      <h1 className="font-display text-2xl">{t("settings.title")}</h1>
      <p className="text-text-muted">{t("settings.empty")}</p>
    </section>
  );
}

export function NotFoundPage() {
  const { t } = useTranslation();
  return (
    <section>
      <h1 className="font-display text-2xl">{t("notFound.title")}</h1>
      <a
        href="/"
        onClick={(event: MouseEvent<HTMLAnchorElement>) => followLink(event, "/")}
        className="text-text underline hover:text-text-muted active:text-text-muted"
      >
        {t("notFound.home")}
      </a>
    </section>
  );
}

export function PluginPage({ catalog, plugin, page }: { catalog: Catalog; plugin: string; page: string }) {
  const { t } = useTranslation();
  const found = catalog.pages.find((entry) => entry.plugin === plugin && entry.id === page);
  if (!found) return <NotFoundPage />;
  return (
    <section>
      <h1 className="font-display text-2xl">{t(found.title)}</h1>
      <p className="text-text-muted">{t("page.pending")}</p>
    </section>
  );
}
