import type { MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { Block, PageView } from "../blocks/Blocks.tsx";
import { ScopeContext, usePageScope } from "../blocks/context.ts";
import { GRID, spanClass } from "../blocks/grid.ts";
import type { Catalog, CatalogWidget } from "../catalog.ts";
import { CustomPageView } from "../custom/CustomPage.tsx";
import { followLink } from "../routes.ts";

// The shell's pages. Pages are the only components that fetch (ADR 0009):
// each owns a data scope that its blocks load through, deduplicated, and
// that leaving the page aborts.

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

export function PluginPage({
  catalog,
  plugin,
  page,
  search = "",
}: {
  catalog: Catalog;
  plugin: string;
  page: string;
  search?: string;
}) {
  const found = catalog.pages.find((entry) => entry.plugin === plugin && entry.id === page);
  if (!found) return <NotFoundPage />;
  // A new key per page: moving between two plugin pages unmounts the old one and aborts its requests.
  if (found.kind === "spec") return <DeclarativePage key={`${plugin}/${page}`} plugin={plugin} spec={found.spec} />;
  return <CustomPageView key={`${plugin}/${page}`} page={found} search={search} />;
}
