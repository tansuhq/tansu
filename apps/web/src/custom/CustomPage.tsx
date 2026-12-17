import { VERSION } from "@tansuhq/ui";
import { Component, type ReactNode, Suspense } from "react";
import { useTranslation } from "react-i18next";
import type { CatalogModulePage } from "../catalog.ts";
import { compatible, lazyPage, paramsOf } from "./page.ts";

/** Contains a custom page that throws, while loading or rendering, so the shell around it keeps working. */
export class PageErrorBoundary extends Component<
  { children: ReactNode; failed: ReactNode; onError?: (error: unknown) => void },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    (this.props.onError ?? console.error)(error);
  }

  override render() {
    return this.state.failed ? this.props.failed : this.props.children;
  }
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h1 className="font-display text-2xl">{title}</h1>
      <p role="alert" className="text-text-muted">
        {children}
      </p>
    </section>
  );
}

/** Mounts a plugin's custom page inside its plugin's style scope, unless its `ui.sdk` range excludes the shell's `@tansuhq/ui`. */
export function CustomPageView({ page, search }: { page: CatalogModulePage; search: string }) {
  const { t } = useTranslation();
  const title = t(page.title);
  if (!compatible(page.sdk))
    return <Notice title={title}>{t("page.incompatible", { range: page.sdk, version: VERSION })}</Notice>;
  const Page = lazyPage(page.url, undefined, page.css);
  // The scope the plugin's stylesheet nests its utilities under (ADR 0028).
  return (
    <div data-tansu-plugin={page.plugin}>
      <PageErrorBoundary failed={<Notice title={title}>{t("page.failed")}</Notice>}>
        <Suspense fallback={<p className="text-text-muted">{t("page.loading")}</p>}>
          <Page plugin={page.plugin} params={paramsOf(search)} />
        </Suspense>
      </PageErrorBoundary>
    </div>
  );
}
