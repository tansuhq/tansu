import type { i18n as I18n } from "i18next";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { InvitePage, LoginPage, SetupPage } from "./auth/AuthPages.tsx";
import { inviteToken, logout, type Session, type SessionUser, sessionPath, startSession } from "./auth/client.ts";
import { type CatalogState, EMPTY_CATALOG, watchCatalog } from "./catalog.ts";
import type { Language } from "./i18n.ts";
import { redirect, usePathname } from "./routes.ts";
import { Shell } from "./Shell.tsx";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

const browserFetch: Fetch = (url, init) => globalThis.fetch(url, init);

/** What the shell shows for a session; data in, events out, so tests render it without a browser. */
export function AppView({
  session,
  pathname,
  search,
  catalog,
  signedIn,
  signOut,
  fetch,
}: {
  session: Session;
  pathname: string;
  search: string;
  catalog: CatalogState;
  signedIn: (user: SessionUser) => void;
  signOut: () => void;
  fetch?: Fetch;
}) {
  const { t } = useTranslation();
  switch (session.phase) {
    case "checking":
      return <p className="p-card text-text-muted">{t("app.loading")}</p>;
    case "offline":
      return (
        <p role="alert" className="p-card text-bad">
          {t("app.offline")}
        </p>
      );
    case "setup":
      return <SetupPage signedIn={signedIn} askCode={session.code === true} {...(fetch ? { fetch } : {})} />;
    case "login": {
      const token = inviteToken(pathname);
      return token ? (
        <InvitePage token={token} signedIn={signedIn} {...(fetch ? { fetch } : {})} />
      ) : (
        <LoginPage signedIn={signedIn} {...(fetch ? { fetch } : {})} />
      );
    }
    case "signed-in":
      return (
        <Shell
          pathname={pathname}
          search={search}
          catalog={catalog.catalog}
          failed={catalog.failed}
          user={session.user}
          signOut={signOut}
        />
      );
  }
}

/** Moves the address bar where the session belongs (setup, login, or away from them). */
export function followSession(session: Session, pathname: string, go: (href: string) => void = redirect): void {
  const target = sessionPath(session, pathname);
  if (target) go(target);
}

/** Switches the UI to the instance's language, once it is known. */
export function followLanguage(i18n: Pick<I18n, "language" | "changeLanguage">, language: string | undefined): void {
  if (language && language !== i18n.language) void i18n.changeLanguage(language);
}

/** Loads the catalog once someone is signed in; returns the cancel, for an effect's cleanup. */
export function watchSignedIn(
  userId: number | null,
  fetch: Fetch,
  i18n: Pick<I18n, "loadNamespaces">,
  report: (state: CatalogState) => void,
): (() => void) | undefined {
  if (userId === null) return undefined;
  return watchCatalog(fetch, (namespaces) => i18n.loadNamespaces(namespaces), report);
}

/** Ends the session, then drops the catalog and shows the login, even if the server could not be told. */
export function signOut(
  fetch: Fetch,
  setCatalog: (state: CatalogState) => void,
  setSession: (session: Session) => void,
  language: Language | undefined,
): Promise<void> {
  return logout(fetch)
    .catch(() => undefined)
    .then(() => {
      setCatalog({ catalog: EMPTY_CATALOG, failed: false });
      setSession({ phase: "login", ...(language ? { language } : {}) });
    });
}

/**
 * While someone is signed in, asks again who they are after a 401: once for
 * a page whose blocks all fail together. A wrong code in Settings answers 401
 * too, and then nothing changes. Returns the cancel, for an effect's cleanup.
 */
export function followExpiry(
  userId: number | null,
  subscribe: ((listener: () => void) => () => void) | undefined,
  fetch: Fetch,
  ended: (session: Session) => void,
): (() => void) | undefined {
  if (userId === null || !subscribe) return undefined;
  let asking = false;
  let live = true;
  const unsubscribe = subscribe(() => {
    if (asking) return;
    asking = true;
    startSession(fetch, (session) => {
      asking = false;
      // A server that cannot be reached says nothing about the session.
      if (live && session.phase !== "offline" && !(session.phase === "signed-in" && session.user.id === userId))
        ended(session);
    });
  });
  return () => {
    live = false;
    unsubscribe();
  };
}

/**
 * Finds out who is here, sends them to setup or login when needed, and
 * once someone is signed in loads their catalog and the plugins' strings.
 */
export function App({
  fetch = browserFetch,
  onUnauthorized,
}: {
  fetch?: Fetch;
  /** Subscribes to 401 answers (auth/expiry.ts). */
  onUnauthorized?: (listener: () => void) => () => void;
}) {
  const { i18n } = useTranslation();
  const pathname = usePathname();
  const [session, setSession] = useState<Session>({ phase: "checking" });
  const [catalog, setCatalog] = useState<CatalogState>({ catalog: EMPTY_CATALOG, failed: false });
  useEffect(() => startSession(fetch, setSession), [fetch]);
  useEffect(() => followSession(session, pathname), [session, pathname]);
  const language = session.phase === "login" || session.phase === "signed-in" ? session.language : undefined;
  useEffect(() => followLanguage(i18n, language), [language, i18n]);
  const userId = session.phase === "signed-in" ? session.user.id : null;
  useEffect(() => watchSignedIn(userId, fetch, i18n, setCatalog), [fetch, i18n, userId]);
  useEffect(
    () =>
      followExpiry(userId, onUnauthorized, fetch, (next) => {
        setCatalog({ catalog: EMPTY_CATALOG, failed: false });
        setSession(next);
      }),
    [fetch, onUnauthorized, userId],
  );
  // Read at each render: usePathname re-renders on every navigation.
  const search = globalThis.location?.search ?? "";
  return (
    <AppView
      session={session}
      pathname={pathname}
      search={search}
      catalog={catalog}
      fetch={fetch}
      // Asked again rather than assumed: setup may have just chosen the UI language.
      signedIn={() => startSession(fetch, setSession)}
      signOut={() => signOut(fetch, setCatalog, setSession, language)}
    />
  );
}
