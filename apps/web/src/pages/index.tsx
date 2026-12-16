import type { MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { Block, PageView } from "../blocks/Blocks.tsx";
import { ScopeContext, usePageScope } from "../blocks/context.ts";
import { GRID, spanClass } from "../blocks/grid.ts";
import type { Catalog, CatalogWidget } from "../catalog.ts";
import { followLink } from "../routes.ts";

// The shell's pages. Pages are the only components that fetch (ADR 0009):
// each owns a data scope that its blocks load through, deduplicated, and
// that leaving the page aborts.

/** Home: every widget, in the catalog's order, each at its default width (arranging comes in M2-17). */
export function HomePage({ widgets }: { widgets: readonly CatalogWidget[] }) {
  const { t } = useTranslation();
  const scope = usePageScope();
  return (
    <section className="flex flex-col gap-grid">
      <h1 className="font-display text-2xl">{t("home.title")}</h1>
      {widgets.length === 0 ? (
        <p className="text-text-muted">{t("home.empty")}</p>
      ) : (
        <ScopeContext value={scope}>
          <div className={GRID}>
            {widgets.map((widget) => (
              <div key={`${widget.plugin}/${widget.id}`} className={spanClass({ md: widget.size.w })}>
                <Block plugin={widget.plugin} spec={widget.spec} />
              </div>
            ))}
          </div>
        </ScopeContext>
      )}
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

function DeclarativePage({ plugin, spec }: { plugin: string; spec: Parameters<typeof PageView>[0]["spec"] }) {
  const scope = usePageScope();
  return (
    <ScopeContext value={scope}>
      <PageView plugin={plugin} spec={spec} />
    </ScopeContext>
  );
}

export function PluginPage({ catalog, plugin, page }: { catalog: Catalog; plugin: string; page: string }) {
  const { t } = useTranslation();
  const found = catalog.pages.find((entry) => entry.plugin === plugin && entry.id === page);
  if (!found) return <NotFoundPage />;
  // A new key per page: moving between two plugin pages unmounts the old one and aborts its requests.
  if (found.kind === "spec") return <DeclarativePage key={`${plugin}/${page}`} plugin={plugin} spec={found.spec} />;
  // Custom pages load through the import map in M1-24.
  return (
    <section>
      <h1 className="font-display text-2xl">{t(found.title)}</h1>
      <p className="text-text-muted">{t("page.pending")}</p>
    </section>
  );
}
