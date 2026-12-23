// A session can end while the shell is open: it expired, an administrator
// disabled the account, or a restore replaced the database. The next answer
// is a 401, wherever it was asked for: a block, a settings page, a plugin's
// own page. This watches every one in a single place, so none of them has to
// know, and App asks again who is signed in.

type Fetch = typeof globalThis.fetch;

const ME = "/api/_tansu/me";

const pathOf = (input: RequestInfo | URL, base: string): string | null => {
  try {
    const url = new URL(input instanceof Request ? input.url : input, base);
    return url.origin === new URL(base).origin ? url.pathname : null;
  } catch {
    return null;
  }
};

export type ExpiryWatch = {
  /** `fetch`, telling the listeners when this server's API answers 401. */
  fetch: Fetch;
  subscribe: (listener: () => void) => () => void;
};

/** Wraps `fetch`; `base` is the page's address. `/me` is left out: it is the question the listeners ask. */
export function watchExpiry(fetch: Fetch, base: string): ExpiryWatch {
  const listeners = new Set<() => void>();
  return {
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      if (response.status === 401) {
        const path = pathOf(input, base);
        if (path?.startsWith("/api/") && path !== ME) for (const listener of [...listeners]) listener();
      }
      return response;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
