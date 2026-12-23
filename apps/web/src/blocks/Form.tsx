import { dataUrl, type FormField, type FormSpec, type OptionsData, OptionsDataSchema } from "@tansuhq/ui/spec";
import { useContext, useId, useReducer, useRef } from "react";
import { useTranslation } from "react-i18next";
import { describedBy, Status, useInvalidFocus } from "../a11y.tsx";
import { FormatContext, useScope } from "./context.ts";
import { blockView } from "./data.ts";
import { currentDay } from "./filter-logic.ts";
import {
  type EditedRow,
  type FormEvents,
  type FormState,
  formEvents,
  formReducer,
  formStart,
  initialValues,
  type ShownOptions,
  selectChoices,
  submitForm,
} from "./form-logic.ts";
import { safeUrl, useOutcomes } from "./load.ts";

export type { FormEvents } from "./form-logic.ts";

// The `form` block (docs/ui/declarative-spec.md, form). FormView is pure:
// state and events come from FormBlock, which sends the form and refreshes
// the page's data once the server accepts it.

export const CONTROL = "h-control w-full border-hairline bg-surface px-2 text-base text-text";
const PRIMARY =
  "h-control bg-primary px-4 text-primary-text pressable hover:opacity-90 active:opacity-80 disabled:opacity-50";
const SECONDARY =
  "h-control border-hairline bg-surface px-4 text-text pressable hover:bg-surface-sunken active:opacity-80 disabled:opacity-50";
const HTML_TYPE: Partial<Record<FormField["input"], string>> = { date: "date", month: "month" };
const NUMERIC = new Set<FormField["input"]>(["number", "money", "percent"]);
const SUFFIX: Partial<Record<FormField["input"], string>> = { percent: " (%)" };

function Control({
  id,
  field,
  state,
  options,
  onChange,
}: {
  id: string;
  field: FormField;
  state: FormState;
  options: ShownOptions;
  onChange: FormEvents["onChange"];
}) {
  const { t } = useTranslation();
  const value = state.values[field.name];
  const text = typeof value === "string" ? value : "";
  const error = state.errors[field.name];
  const common = {
    id,
    name: field.name,
    required: field.required,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": describedBy(id, { help: Boolean(field.help), error: Boolean(error) }),
  };
  switch (field.input) {
    case "toggle":
      return (
        <input
          {...common}
          type="checkbox"
          checked={value === true}
          onChange={(event) => onChange(field.name, event.target.checked)}
          className="size-5 accent-primary"
        />
      );
    case "select":
      return (
        <select
          {...common}
          value={text}
          onChange={(event) => onChange(field.name, event.target.value)}
          className={CONTROL}
        >
          <option value="">{t("settings.choose")}</option>
          {(options[field.name] ?? []).map((option) => (
            <option key={String(option.value)} value={String(option.value)}>
              {option.translate ? t(option.label) : option.label}
            </option>
          ))}
        </select>
      );
    case "textarea":
      return (
        <textarea
          {...common}
          value={text}
          rows={3}
          maxLength={field.maxLength}
          onChange={(event) => onChange(field.name, event.target.value)}
          className="w-full border-hairline bg-surface p-2 text-base text-text"
        />
      );
    default:
      return (
        <input
          {...common}
          type={HTML_TYPE[field.input] ?? "text"}
          inputMode={NUMERIC.has(field.input) ? "decimal" : undefined}
          maxLength={field.maxLength}
          value={text}
          onChange={(event) => onChange(field.name, event.target.value)}
          className={CONTROL}
        />
      );
  }
}

function Outcome({ spec, state, events }: { spec: FormSpec; state: FormState; events: FormEvents }) {
  const { t } = useTranslation();
  switch (state.status) {
    case "stale":
      return (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <p className="text-bad">{t("blocks.form.stale")}</p>
          <button type="button" onClick={events.onReload} className={SECONDARY}>
            {t("blocks.form.reload")}
          </button>
        </div>
      );
    case "failed":
      return (
        <p role="alert" className="text-sm text-bad">
          {state.message ?? t("blocks.form.failed")}
        </p>
      );
    case "confirming":
      return (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <p>{t("blocks.form.confirmDelete")}</p>
          <button type="button" onClick={events.onConfirm} className={PRIMARY}>
            {t(spec.submit.label)}
          </button>
          <button type="button" onClick={events.onCancel} className={SECONDARY}>
            {t("blocks.form.cancel")}
          </button>
        </div>
      );
    default:
      return null;
  }
}

export function FormView({
  spec,
  state,
  options,
  events,
}: {
  spec: FormSpec;
  state: FormState;
  options: ShownOptions;
  events: FormEvents;
}) {
  const { t } = useTranslation();
  const prefix = useId();
  const form = useRef<HTMLFormElement>(null);
  const sent = useInvalidFocus(form, state.errors);
  return (
    <section className="flex h-full flex-col gap-2 border-token bg-surface p-card">
      <h2 className="text-sm text-text-muted">{t(spec.title)}</h2>
      <form
        ref={form}
        noValidate
        className="flex flex-col gap-grid"
        onSubmit={(event) => {
          event.preventDefault();
          sent();
          events.onSubmit();
        }}
      >
        {spec.fields.map((field) => {
          const id = `${prefix}-${field.name}`;
          const error = state.errors[field.name];
          return (
            <div key={field.name} className="flex flex-col gap-1">
              <label htmlFor={id} className="text-sm">
                {t(field.label)}
                {field.required ? " *" : ""}
                {SUFFIX[field.input] ?? ""}
              </label>
              <Control id={id} field={field} state={state} options={options} onChange={events.onChange} />
              {field.help ? (
                <p id={`${id}-help`} className="text-sm text-text-muted">
                  {t(field.help)}
                </p>
              ) : null}
              {error ? (
                <p id={`${id}-error`} className="text-sm text-bad">
                  {t(error)}
                </p>
              ) : null}
            </div>
          );
        })}
        <div>
          <button type="submit" disabled={state.status === "sending"} className={PRIMARY}>
            {t(spec.submit.label)}
          </button>
        </div>
        <Status className="text-sm text-good">{state.status === "saved" ? t("blocks.form.saved") : null}</Status>
        <Outcome spec={spec} state={state} events={events} />
      </form>
    </section>
  );
}

/** The choices of each select, a form's or a filter's, that loads them from its own plugin's API: none while loading or after a failure. */
export function useLoadedOptions(
  plugin: string,
  spec: { fields: readonly Pick<FormField, "name" | "input" | "options">[] },
): Record<string, OptionsData> {
  const loading = spec.fields.flatMap((field) =>
    field.input === "select" && field.options && !Array.isArray(field.options)
      ? [{ name: field.name, path: field.options.path }]
      : [],
  );
  const outcomes = useOutcomes(loading.map(({ path }) => safeUrl(() => dataUrl(plugin, { path }))));
  const loaded: Record<string, OptionsData> = {};
  loading.forEach(({ name }, index) => {
    const view = blockView(outcomes[index] ?? { status: "loading" }, OptionsDataSchema, () => false);
    loaded[name] = view.state === "ready" ? view.data : [];
  });
  return loaded;
}

export function FormBlock({
  plugin,
  spec,
  row,
  onClose,
  confirmed = false,
}: {
  plugin: string;
  spec: FormSpec;
  row?: EditedRow;
  onClose?: () => void;
  confirmed?: boolean;
}) {
  const scope = useScope();
  const { currencyExponent: exponent, timeZone } = useContext(FormatContext);
  const initial = () => initialValues(spec, exponent, currentDay(new Date(), timeZone), row);
  const [state, dispatch] = useReducer(formReducer, null, () => formStart(initial()));
  const { choices, options } = selectChoices(spec, useLoadedOptions(plugin, spec));
  const events = formEvents({
    spec,
    state,
    dispatch,
    exponent,
    choices,
    initial,
    confirmed,
    ...(row ? { row } : {}),
    submit: (body) => submitForm((url, init) => globalThis.fetch(url, init), plugin, spec, body),
    refresh: scope.refresh,
    ...(onClose ? { close: onClose } : {}),
  });
  return <FormView spec={spec} state={state} options={options} events={events} />;
}
