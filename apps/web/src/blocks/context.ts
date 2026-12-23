import type { FormatOptions } from "@tansuhq/ui";
import { createContext, useContext, useEffect, useState } from "react";
import { createDataScope, type DataScope } from "./data.ts";

/** The settings every block reads: the instance's locale, currency and time zone, the UI language. */
export const FormatContext = createContext<Omit<FormatOptions, "decimals"> & { timeZone: string }>({
  numberLocale: "en-US",
  currency: "EUR",
  currencyExponent: 2,
  language: "en",
  timeZone: "UTC",
});

/** The values of the page's filters, by reference (`period.from`); empty where there are none, as on Home. */
export const FiltersContext = createContext<Readonly<Record<string, string>>>({});

/** The data scope of the page a block sits on. */
export const ScopeContext = createContext<DataScope | null>(null);

export function useScope(): DataScope {
  const scope = useContext(ScopeContext);
  if (!scope) throw new Error("a declarative block must sit inside a page's data scope");
  return scope;
}

/** A page's data scope: one per page, aborted when the page goes (ADR 0009: only pages fetch). */
export function usePageScope(): DataScope {
  const [scope] = useState(() => createDataScope((url, init) => globalThis.fetch(url, init)));
  useEffect(() => () => scope.abort(), [scope]);
  return scope;
}
