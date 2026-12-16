import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { type CatalogState, EMPTY_CATALOG, watchCatalog } from "./catalog.ts";
import { usePathname } from "./routes.ts";
import { Shell } from "./Shell.tsx";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const browserFetch: Fetch = (url, init) => globalThis.fetch(url, init);

/** Loads the user's catalog and the plugins' strings once, then renders the shell at the current path. */
export function App({ fetch = browserFetch }: { fetch?: Fetch }) {
  const { i18n } = useTranslation();
  const pathname = usePathname();
  const [state, setState] = useState<CatalogState>({ catalog: EMPTY_CATALOG, failed: false });
  useEffect(() => watchCatalog(fetch, (namespaces) => i18n.loadNamespaces(namespaces), setState), [fetch, i18n]);
  return <Shell pathname={pathname} catalog={state.catalog} failed={state.failed} />;
}
