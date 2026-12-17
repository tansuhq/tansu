import type { ConfigSchema } from "@tansuhq/sdk";
import { type FormValues, fromForm, toForm } from "./form.ts";

// Settings → Plugins → name: loading, editing and saving one plugin's
// settings through GET and PUT /api/_tansu/plugins/:id/config. The state
// moves through `settingsReducer`, so the page component only wires events.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export const configUrl = (plugin: string) => `/api/_tansu/plugins/${encodeURIComponent(plugin)}/config`;

type Problem = { error?: { code?: string; message?: string; fields?: Record<string, string> } };

type Secrets = Record<string, boolean>;
/** Stored fields the plugin's current schema refuses (path → i18n key): they read as defaults until a save. */
type Review = Record<string, string>;

export type Loaded =
  | { ok: true; schema: ConfigSchema; config: Record<string, unknown>; secrets: Secrets; review: Review }
  | { ok: false; message: string };

export async function loadSettings(fetch: Fetch, plugin: string): Promise<Loaded> {
  const response = await fetch(configUrl(plugin), {
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });
  const body = (await response.json().catch(() => ({}))) as Problem & {
    schema?: ConfigSchema;
    config?: Record<string, unknown>;
    secrets?: Secrets;
    invalid?: Review;
  };
  if (response.ok && body.schema)
    return {
      ok: true,
      schema: body.schema,
      config: body.config ?? {},
      secrets: body.secrets ?? {},
      review: body.invalid ?? {},
    };
  return { ok: false, message: body.error?.message ?? `settings: ${response.status}` };
}

export type Saved =
  | { ok: true; config: Record<string, unknown>; secrets: Secrets; review: Review }
  | { ok: false; fields: Record<string, string> }
  | { ok: false; message: string };

export async function saveSettings(fetch: Fetch, plugin: string, config: Record<string, unknown>): Promise<Saved> {
  const response = await fetch(configUrl(plugin), {
    method: "PUT",
    credentials: "same-origin",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(config),
  });
  const body = (await response.json().catch(() => ({}))) as Problem & {
    config?: Record<string, unknown>;
    secrets?: Secrets;
    invalid?: Review;
  };
  if (response.ok)
    return { ok: true, config: body.config ?? config, secrets: body.secrets ?? {}, review: body.invalid ?? {} };
  if (response.status === 422 && body.error?.fields) return { ok: false, fields: body.error.fields };
  return { ok: false, message: body.error?.message ?? `settings: ${response.status}` };
}

export type SettingsState =
  | { phase: "loading" }
  | { phase: "failed"; message: string }
  | {
      phase: "editing" | "saving" | "saved";
      schema: ConfigSchema;
      values: FormValues;
      /** Which write-only fields have a stored value. */
      secrets: Secrets;
      /** What the server found invalid in the stored settings; shown until a save clears it. */
      review: Review;
      errors: Record<string, string>;
      message?: string;
    };

export type SettingsAction =
  | { type: "loaded"; result: Loaded; exponent: number }
  | { type: "change"; path: string; value: string | boolean }
  | { type: "submit" }
  | { type: "invalid"; fields: Record<string, string> }
  | { type: "saved"; result: Saved; exponent: number };

export function settingsReducer(state: SettingsState, action: SettingsAction): SettingsState {
  switch (action.type) {
    case "loaded":
      return action.result.ok
        ? {
            phase: "editing",
            schema: action.result.schema,
            values: toForm(action.result.schema, action.result.config, action.exponent),
            secrets: action.result.secrets,
            review: action.result.review,
            // Each invalid field shows its reason in place, as after a refused save.
            errors: { ...action.result.review },
          }
        : { phase: "failed", message: action.result.message };
    case "change": {
      if (state.phase === "loading" || state.phase === "failed") return state;
      const { [action.path]: _, ...errors } = state.errors;
      return { ...state, phase: "editing", values: { ...state.values, [action.path]: action.value }, errors };
    }
    case "submit":
      return state.phase === "editing" ? { ...state, phase: "saving", errors: {} } : state;
    case "invalid":
      return state.phase === "saving" ? { ...state, phase: "editing", errors: action.fields } : state;
    case "saved": {
      if (state.phase !== "saving") return state;
      const { result } = action;
      if (result.ok)
        return {
          ...state,
          phase: "saved",
          values: toForm(state.schema, result.config, action.exponent),
          secrets: result.secrets,
          review: result.review,
          errors: { ...result.review },
        };
      if ("fields" in result) return { ...state, phase: "editing", errors: result.fields };
      return { ...state, phase: "editing", errors: {}, message: result.message };
    }
  }
}

/** The reviewed fields the form has no input for: the plugin's update removed them. */
export function removedFields(schema: ConfigSchema, review: Review): string[] {
  return Object.keys(review).filter((path) => !((path.split(".")[0] ?? "") in schema.properties));
}

/** Converts the form and saves it; a field that does not parse never leaves the browser. */
export async function submitSettings(
  fetch: Fetch,
  plugin: string,
  state: SettingsState,
  exponent: number,
  dispatch: (action: SettingsAction) => void,
): Promise<void> {
  if (state.phase !== "saving") return;
  const parsed = fromForm(state.schema, state.values, exponent);
  if (!parsed.ok) return dispatch({ type: "invalid", fields: parsed.fields });
  try {
    dispatch({ type: "saved", result: await saveSettings(fetch, plugin, parsed.config), exponent });
  } catch (error) {
    dispatch({ type: "saved", result: { ok: false, message: (error as Error).message }, exponent });
  }
}

/** Loads a plugin's settings and reports them, unless the returned function ran first. */
export function startSettings(
  fetch: Fetch,
  plugin: string,
  exponent: number,
  dispatch: (action: SettingsAction) => void,
): () => void {
  let live = true;
  loadSettings(fetch, plugin).then(
    (result) => {
      if (live) dispatch({ type: "loaded", result, exponent });
    },
    (error: Error) => {
      if (live) dispatch({ type: "loaded", result: { ok: false, message: error.message }, exponent });
    },
  );
  return () => {
    live = false;
  };
}

/** The form's events as actions: a change per field, and a submit that never reloads the page. */
export function formEvents(dispatch: (action: SettingsAction) => void) {
  return {
    onChange: (path: string, value: string | boolean) => dispatch({ type: "change", path, value }),
    onSubmit: (event: { preventDefault(): void }) => {
      event.preventDefault();
      dispatch({ type: "submit" });
    },
  };
}
