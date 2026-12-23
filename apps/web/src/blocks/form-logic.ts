import { dataUrl, FieldErrorsSchema, type FormField, type FormSpec } from "@tansuhq/ui/spec";

// The `form` block's logic (docs/ui/declarative-spec.md, form), apart from
// React. What the user types is text; the body sent is JSON in the units
// the API stores: money in minor units, a percent as a rate. The server
// answers 2xx, 409 for a stale row, 422 with the fields it refused, or an
// error with a message.

export type Values = Record<string, string | boolean>;
/** Field name to i18n key. */
export type Errors = Record<string, string>;
/** A select's values by field name: static options, or the ones its path answered. */
export type Choices = Record<string, readonly (string | number)[]>;
/** A row being edited: its `id` and `version` go back with the body. */
export type EditedRow = { id: string | number; version?: unknown } & Record<string, unknown>;

const DECIMAL = /^([+-]?)(\d{1,15})(?:[.,](\d{1,12}))?$/;
const DATE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

const realDate = (text: string) => {
  const match = DATE.exec(text);
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.getUTCDate() === Number(match[3]);
};

type Parsed = { ok: true; value: unknown } | { ok: false; error: string };
const fail = (error: string): Parsed => ({ ok: false, error });

/** A decimal as typed, `.` or `,` before the fraction and no grouping, as [sign, whole, fraction]. */
function decimal(text: string): [number, string, string] | null {
  const match = DECIMAL.exec(text);
  return match ? [match[1] === "-" ? -1 : 1, match[2] as string, match[3] ?? ""] : null;
}

function numeric(field: FormField, text: string, exponent: number): Parsed {
  const parts = decimal(text);
  if (!parts) return fail("validation.format");
  const [sign, whole, fraction] = parts;
  let value: number;
  if (field.input === "money") {
    // Exact: digits are shifted as text, never multiplied as a float.
    if (fraction.length > exponent) return fail("validation.format");
    value = sign * Number(`${whole}${fraction.padEnd(exponent, "0")}`);
    if (!Number.isSafeInteger(value)) return fail("validation.tooLarge");
  } else {
    value = sign * Number(`${whole}.${fraction || "0"}`);
    if (field.input === "percent") value = Number((value / 100).toPrecision(12));
  }
  if (field.min !== undefined && value < field.min) return fail("validation.tooSmall");
  if (field.max !== undefined && value > field.max) return fail("validation.tooLarge");
  return { ok: true, value: value === 0 ? 0 : value };
}

/** One field's value to send, or the i18n key of what is wrong with it. An empty optional field sends `null`. */
export function parseField(field: FormField, raw: string | boolean, exponent: number, choices: Choices = {}): Parsed {
  if (field.input === "toggle") return { ok: true, value: raw === true };
  const text = typeof raw === "string" ? (field.input === "textarea" ? raw : raw.trim()) : "";
  if (text.trim() === "") return field.required ? fail("validation.required") : { ok: true, value: null };
  switch (field.input) {
    case "text":
    case "textarea":
      return field.maxLength !== undefined && text.length > field.maxLength
        ? fail("validation.tooLong")
        : { ok: true, value: text };
    case "number":
    case "money":
    case "percent":
      return numeric(field, text, exponent);
    case "date":
      return realDate(text) ? { ok: true, value: text } : fail("validation.format");
    case "month":
      return MONTH.test(text) ? { ok: true, value: text } : fail("validation.format");
    case "select": {
      const choice = (choices[field.name] ?? []).find((value) => String(value) === text);
      return choice === undefined ? fail("validation.choice") : { ok: true, value: choice };
    }
  }
}

/**
 * The JSON body for the form's submit, or every field's error. An edit
 * sends the row's `id` and `version` too.
 */
export function formBody(
  spec: Pick<FormSpec, "fields">,
  values: Values,
  exponent: number,
  choices: Choices = {},
  row?: EditedRow,
): { ok: true; body: Record<string, unknown> } | { ok: false; errors: Errors } {
  const body: Record<string, unknown> = {};
  const errors: Errors = {};
  for (const field of spec.fields) {
    const parsed = parseField(field, values[field.name] ?? "", exponent, choices);
    if (parsed.ok) body[field.name] = parsed.value;
    else errors[field.name] = parsed.error;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  if (row) {
    body.id = row.id;
    if (row.version !== undefined) body.version = row.version;
  }
  return { ok: true, body };
}

/** A default as the input holds it; `today` is the day in the instance's time zone. */
function startOf(field: FormField, today: string): string {
  if (field.default === undefined) return "";
  if (field.input === "date") return today;
  return field.input === "month" ? today.slice(0, 7) : String(field.default);
}

/** What the inputs start with: their defaults or blank, or the edited row's values in the units the user types. */
export function initialValues(
  spec: Pick<FormSpec, "fields">,
  exponent: number,
  today: string,
  row?: EditedRow,
): Values {
  const values: Values = {};
  for (const field of spec.fields) {
    const value = row?.[field.name];
    if (field.input === "toggle") values[field.name] = value === true;
    else if (!row) values[field.name] = startOf(field, today);
    else if (value === null || value === undefined) values[field.name] = "";
    else if (field.input === "money" && Number.isSafeInteger(value))
      values[field.name] = ((value as number) / 10 ** exponent).toFixed(exponent);
    else if (field.input === "percent" && typeof value === "number")
      values[field.name] = String(Number((value * 100).toPrecision(12)));
    else values[field.name] = typeof value === "object" ? "" : String(value);
  }
  return values;
}

export type SubmitResult =
  | { kind: "done" }
  | { kind: "stale" }
  | { kind: "fields"; errors: Errors }
  | { kind: "failed"; message: string | null };

/** The outcome of a submit from its status and body. */
export function submitResult(status: number, body: unknown): SubmitResult {
  if (status >= 200 && status < 300) return { kind: "done" };
  if (status === 409) return { kind: "stale" };
  const fields = status === 422 ? FieldErrorsSchema.safeParse(body) : null;
  if (fields?.success) return { kind: "fields", errors: fields.data.error.fields };
  const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
  return { kind: "failed", message: typeof message === "string" ? message.slice(0, 300) : null };
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Sends the form to its own plugin's API, as JSON, and reads the outcome; a network failure is a failure. */
export async function submitForm(
  fetch: Fetch,
  plugin: string,
  spec: Pick<FormSpec, "submit">,
  body: Record<string, unknown>,
): Promise<SubmitResult> {
  try {
    const response = await fetch(dataUrl(plugin, { path: spec.submit.path }), {
      method: spec.submit.method,
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    });
    const answer = await response.json().catch(() => null);
    return submitResult(response.status, answer);
  } catch {
    return { kind: "failed", message: null };
  }
}

export type FormStatus = "idle" | "confirming" | "sending" | "saved" | "stale" | "failed";
export type FormState = { values: Values; errors: Errors; status: FormStatus; message: string | null };

export type FormAction =
  | { type: "change"; name: string; value: string | boolean }
  | { type: "invalid"; errors: Errors }
  | { type: "confirm" }
  | { type: "cancel" }
  | { type: "send" }
  | { type: "result"; result: SubmitResult; initial: Values }
  | { type: "reset"; initial: Values };

export const formStart = (values: Values): FormState => ({ values, errors: {}, status: "idle", message: null });

/** The form's state after an action. A saved form starts again from `initial`; a field the user changes loses its error. */
export function formReducer(state: FormState, action: FormAction): FormState {
  switch (action.type) {
    case "change": {
      const { [action.name]: _, ...errors } = state.errors;
      const status = state.status === "saved" || state.status === "confirming" ? "idle" : state.status;
      return { ...state, values: { ...state.values, [action.name]: action.value }, errors, status };
    }
    case "invalid":
      return { ...state, errors: action.errors, status: "idle", message: null };
    case "confirm":
      return { ...state, status: "confirming", message: null };
    case "cancel":
      return { ...state, status: "idle" };
    case "send":
      return { ...state, errors: {}, status: "sending", message: null };
    case "reset":
      return formStart(action.initial);
    case "result":
      switch (action.result.kind) {
        case "done":
          return { ...formStart(action.initial), status: "saved" };
        case "stale":
          return { ...state, status: "stale" };
        case "fields":
          return { ...state, errors: action.result.errors, status: "idle" };
        case "failed":
          return { ...state, status: "failed", message: action.result.message };
      }
  }
}

/** A select's choices as shown: static ones with i18n labels, loaded ones with user labels. */
export type ShownOptions = Record<string, { value: string | number; label: string; translate: boolean }[]>;

/** Every select's choices, to check and to show: static ones from the spec, the rest as `loaded`. */
export function selectChoices(
  spec: { fields: readonly Pick<FormField, "name" | "input" | "options">[] },
  loaded: Readonly<Record<string, readonly { value: string | number; label: string }[]>>,
): { choices: Choices; options: ShownOptions } {
  const choices: Choices = {};
  const options: ShownOptions = {};
  for (const field of spec.fields) {
    if (field.input !== "select") continue;
    const list = Array.isArray(field.options)
      ? field.options.map((option) => ({ ...option, translate: true }))
      : (loaded[field.name] ?? []).map((option) => ({ ...option, translate: false }));
    choices[field.name] = list.map((option) => option.value);
    options[field.name] = list;
  }
  return { choices, options };
}

export type FormEvents = {
  onChange: (name: string, value: string | boolean) => void;
  onSubmit: () => void;
  onConfirm: () => void;
  onCancel: () => void;
  onReload: () => void;
};

/**
 * What the form does on each event. Submit checks the fields first, and a
 * DELETE asks for confirmation before it sends, unless something did. Once the server accepts,
 * or the user reloads a stale form, the page's data is refreshed.
 */
export function formEvents(context: {
  spec: Pick<FormSpec, "fields" | "submit">;
  state: FormState;
  dispatch: (action: FormAction) => void;
  exponent: number;
  choices: Choices;
  /** Read when the form starts again, which may be on another day. */
  initial: () => Values;
  row?: EditedRow;
  submit: (body: Record<string, unknown>) => Promise<SubmitResult>;
  refresh: () => void;
  /** An edit dialog's close: after a save, and on a reload, whose fresh row the user reopens. */
  close?: () => void;
  /** Whether a DELETE was asked for already, as in a table's delete dialog. */
  confirmed?: boolean;
}): FormEvents {
  const { spec, state, dispatch, initial, refresh, close } = context;
  const send = () => {
    const built = formBody(spec, state.values, context.exponent, context.choices, context.row);
    if (!built.ok) return dispatch({ type: "invalid", errors: built.errors });
    dispatch({ type: "send" });
    void context.submit(built.body).then((result) => {
      dispatch({ type: "result", result, initial: initial() });
      if (result.kind !== "done") return;
      refresh();
      close?.();
    });
  };
  return {
    onChange: (name, value) => dispatch({ type: "change", name, value }),
    onSubmit: () => (spec.submit.method === "DELETE" && !context.confirmed ? dispatch({ type: "confirm" }) : send()),
    onConfirm: send,
    onCancel: () => dispatch({ type: "cancel" }),
    onReload: () => {
      dispatch({ type: "reset", initial: initial() });
      refresh();
      close?.();
    },
  };
}
