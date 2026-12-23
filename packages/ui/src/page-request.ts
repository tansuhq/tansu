export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** A request the plugin refused, or that never arrived; `key` is the i18n key that says why. */
export class Refused extends Error {
  readonly key: string;
  constructor(key: string) {
    super(key);
    this.key = key;
  }
}

export type Ask = <T>(path: string, method?: string, body?: unknown) => Promise<T>;

/**
 * Asks a plugin's own routes, in JSON. A refusal throws `Refused` with the
 * first field's message, or one of the plugin's `errors.offline`,
 * `errors.gone` (404) and `errors.failed`.
 */
export const askPlugin =
  (fetch: Fetch, plugin: string): Ask =>
  async <T>(path: string, method = "GET", body?: unknown): Promise<T> => {
    const sends = body !== undefined;
    const response = await fetch(`/api/p/${plugin}${path}`, {
      method,
      credentials: "same-origin",
      headers: { accept: "application/json", ...(sends && { "content-type": "application/json" }) },
      ...(sends && { body: JSON.stringify(body) }),
    }).catch(() => null);
    if (!response) throw new Refused(`${plugin}:errors.offline`);
    const answer = (await response.json().catch(() => null)) as { error?: { fields?: Record<string, string> } } | null;
    if (response.ok && answer) return answer as T;
    const known = Object.values(answer?.error?.fields ?? {})[0];
    throw new Refused(known ?? `${plugin}:errors.${response.status === 404 ? "gone" : "failed"}`);
  };
