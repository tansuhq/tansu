// The install and upgrade dialog (M2-07): a dry run, the admin's
// confirmation, the install through POST /api/_tansu/plugins/install, then
// the restart until the new process answers. The phases move through
// `installReducer`; `installStep` runs the request each phase waits on.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type CandidateDetails = {
  pluginId: string;
  kind: string;
  engines: string | null;
  enginesSatisfied: boolean;
  provides: string[];
  requires: { contract: string; satisfied: boolean }[];
};

/** POST /api/_tansu/plugins/install/check's answer. */
export type Check = {
  package: string;
  version: string;
  installed: string | null;
  installable: boolean;
  reason: string | null;
  plugin: CandidateDetails | null;
};

/** A row of GET /api/_tansu/plugins. */
export type LoadedPlugin = {
  package: string;
  pluginId: string | null;
  version: string | null;
  source: "standard" | "installed";
  state: "ready" | "disabled";
  reason: string | null;
  /** Whether an admin's switch keeps it off. */
  disabledByAdmin: boolean;
};

export type InstallState =
  | { phase: "idle" }
  | { phase: "checking"; name: string; version: string; verified: boolean }
  | { phase: "confirm"; check: Check; verified: boolean }
  | { phase: "installing"; check: Check; verified: boolean }
  | { phase: "restarting"; check: Check; verified: boolean }
  | { phase: "done"; check: Check }
  | { phase: "failed"; code: string; detail: string | null; check: Check | null };

export type InstallAction =
  | { type: "open"; name: string; version?: string; verified: boolean }
  | { type: "checked"; check: Check }
  | { type: "confirm" }
  | { type: "accepted" }
  | { type: "refused"; code: string; detail: string | null }
  | { type: "restarted"; plugin: LoadedPlugin | null }
  | { type: "timeout" }
  | { type: "close" };

/** Whether the dialog may be closed: not while npm runs or the server restarts. */
export const closable = (state: InstallState) => state.phase !== "installing" && state.phase !== "restarting";

export function installReducer(state: InstallState, action: InstallAction): InstallState {
  switch (action.type) {
    case "open":
      return state.phase === "idle"
        ? { phase: "checking", name: action.name, version: action.version ?? "latest", verified: action.verified }
        : state;
    case "close":
      return closable(state) ? { phase: "idle" } : state;
    case "checked":
      return state.phase === "checking" ? { phase: "confirm", check: action.check, verified: state.verified } : state;
    case "confirm":
      return state.phase === "confirm" && state.check.installable ? { ...state, phase: "installing" } : state;
    case "accepted":
      return state.phase === "installing" ? { ...state, phase: "restarting" } : state;
    case "refused":
      return state.phase === "checking" || state.phase === "installing"
        ? {
            phase: "failed",
            code: action.code,
            detail: action.detail,
            check: state.phase === "installing" ? state.check : null,
          }
        : state;
    case "restarted": {
      if (state.phase !== "restarting") return state;
      const { check } = state;
      const plugin = action.plugin;
      // The new process runs the version asked for: loaded, or loaded and disabled.
      if (plugin?.version === check.version)
        return plugin.state === "ready"
          ? { phase: "done", check }
          : { phase: "failed", code: "disabled", detail: plugin.reason, check };
      // The supervisor restored the previous plugins after two failed boots.
      return { phase: "failed", code: "rolled_back", detail: null, check };
    }
    case "timeout":
      return state.phase === "restarting"
        ? { phase: "failed", code: "timeout", detail: null, check: state.check }
        : state;
  }
}

export const post = (body: unknown): RequestInit => ({
  method: "POST",
  credentials: "same-origin",
  headers: { "content-type": "application/json", accept: "application/json" },
  body: JSON.stringify(body),
});

export async function refusal(response: Response): Promise<Extract<InstallAction, { type: "refused" }>> {
  const body = (await response.json().catch(() => ({}))) as { error?: { code?: unknown; message?: unknown } };
  const code = typeof body.error?.code === "string" ? body.error.code : "unknown";
  const detail = typeof body.error?.message === "string" ? body.error.message : null;
  return { type: "refused", code, detail };
}

export const network = (): Extract<InstallAction, { type: "refused" }> => ({
  type: "refused",
  code: "network",
  detail: null,
});

export type RestartOptions = {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  intervalMs?: number;
  timeoutMs?: number;
};

/**
 * Polls GET /api/_tansu/plugins until the new process answers. The old one
 * answers for a moment after the 202, so an answer only counts once it shows
 * the version asked for or follows a moment when the server did not answer.
 */
export async function awaitRestart(
  fetch: Fetch,
  check: Pick<Check, "package" | "version">,
  options: RestartOptions = {},
  /** Whether a row can only come from the new process; the installed version by default. */
  isNew: (plugin: LoadedPlugin | null) => boolean = (plugin) => plugin?.version === check.version,
): Promise<Extract<InstallAction, { type: "restarted" | "timeout" }>> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const interval = options.intervalMs ?? 1000;
  const deadline = now() + (options.timeoutMs ?? 180_000);
  let wentDown = false;
  while (now() < deadline) {
    await sleep(interval);
    const response = await fetch("/api/_tansu/plugins", {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    }).catch(() => null);
    if (!response?.ok) {
      wentDown = true;
      continue;
    }
    const body = (await response.json().catch(() => null)) as { plugins?: LoadedPlugin[] } | null;
    const plugin = body?.plugins?.find((row) => row.package === check.package) ?? null;
    if (isNew(plugin) || wentDown) return { type: "restarted", plugin };
  }
  return { type: "timeout" };
}

/** The request the current phase waits on, as the action its answer leads to; null when it waits on the admin. */
export function installStep(
  state: InstallState,
  fetch: Fetch,
  options: RestartOptions = {},
): Promise<InstallAction> | null {
  if (state.phase === "checking")
    return fetch("/api/_tansu/plugins/install/check", post({ name: state.name, version: state.version })).then(
      async (response): Promise<InstallAction> =>
        response.ok ? { type: "checked", check: (await response.json()) as Check } : refusal(response),
      network,
    );
  if (state.phase === "installing")
    return fetch("/api/_tansu/plugins/install", post({ name: state.check.package, version: state.check.version })).then(
      (response): Promise<InstallAction> | InstallAction =>
        response.status === 202 ? { type: "accepted" } : refusal(response),
      network,
    );
  if (state.phase === "restarting") return awaitRestart(fetch, state.check, options);
  return null;
}
