import { type MouseEvent, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { PageView } from "../blocks/Blocks.tsx";
import { FiltersContext, ScopeContext, usePageScope } from "../blocks/context.ts";
import { FiltersBar } from "../blocks/Filters.tsx";
import { currentMonth, readFilters, withFilter } from "../blocks/filter-logic.ts";
import type { Catalog } from "../catalog.ts";
import { CustomPageView } from "../custom/CustomPage.tsx";
import { followLink, redirect, useSearch } from "../routes.ts";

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

function DeclarativePage({
  plugin,
  spec,
  timeZone,
  initialSearch,
}: {
  plugin: string;
  spec: Parameters<typeof PageView>[0]["spec"];
  timeZone: string;
  initialSearch: string;
}) {
  const scope = usePageScope();
  const search = useSearch(initialSearch);
  const month = currentMonth(new Date(), timeZone);
  const filters = useMemo(() => readFilters(spec.filters ?? [], search, month), [spec.filters, search, month]);
  // Replaced, not pushed: Back leaves the page instead of undoing filters one by one.
  const onChange = (ref: string, value: string) =>
    redirect(`${window.location.pathname}${withFilter(spec.filters ?? [], window.location.search, month, ref, value)}`);
  return (
    <ScopeContext value={scope}>
      <FiltersContext value={filters}>
        <PageView
          plugin={plugin}
          spec={spec}
          filters={
            spec.filters?.length ? (
              <FiltersBar plugin={plugin} filters={spec.filters} values={filters} onChange={onChange} />
            ) : null
          }
        />
      </FiltersContext>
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
  if (found.kind === "spec")
    return (
      <DeclarativePage
        key={`${plugin}/${page}`}
        plugin={plugin}
        spec={found.spec}
        timeZone={catalog.instance.timeZone}
        initialSearch={search}
      />
    );
  return <CustomPageView key={`${plugin}/${page}`} page={found} search={search} />;
}
