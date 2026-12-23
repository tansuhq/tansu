import { useTranslation } from "react-i18next";
import { describedBy } from "../a11y.tsx";
import { checkedChange, clearKey, type Field, type FormValues } from "./form.ts";

// The generated form. Pure: values, errors and events come from the page.
// Text inputs are 16px (text-base) so iOS does not zoom (docs/theming.md).

const CONTROL = "h-control w-full border-hairline bg-surface px-2 text-base text-text";
const HTML_TYPE: Readonly<Record<string, string>> = {
  text: "text",
  password: "password",
  number: "text",
  money: "text",
  percent: "text",
  month: "month",
  date: "date",
  url: "url",
};

type Props = {
  fields: readonly Field[];
  values: FormValues;
  errors: Readonly<Record<string, string>>;
  onChange: (path: string, value: string | boolean) => void;
};

function Control({ field, values, errors, onChange }: { field: Field & { kind: "input" } } & Omit<Props, "fields">) {
  const { t } = useTranslation();
  const value = values[field.path];
  const text = typeof value === "string" ? value : "";
  const error = Boolean(errors[field.path]);
  const common = {
    id: field.path,
    name: field.path,
    required: field.required,
    "aria-invalid": error || undefined,
    "aria-describedby": describedBy(field.path, { help: Boolean(field.help), error }),
  };
  switch (field.input) {
    case "toggle":
      return (
        <input
          {...common}
          type="checkbox"
          checked={value === true}
          onChange={(event) => onChange(field.path, event.target.checked)}
          className="size-5 accent-primary"
        />
      );
    case "select":
      return (
        <select
          {...common}
          value={text}
          onChange={(event) => onChange(field.path, event.target.value)}
          className={CONTROL}
        >
          <option value="">{t("settings.choose")}</option>
          {field.options?.map((option) => (
            <option key={String(option)} value={String(option)}>
              {String(option)}
            </option>
          ))}
        </select>
      );
    case "textarea":
    case "list":
      return (
        <textarea
          {...common}
          value={text}
          rows={field.input === "list" ? 4 : 3}
          onChange={(event) => onChange(field.path, event.target.value)}
          className="w-full border-hairline bg-surface p-2 text-base text-text"
        />
      );
    default:
      return (
        <input
          {...common}
          {...(field.secret
            ? {
                autoComplete: "new-password",
                placeholder: t(field.secret.set ? "settings.secret.set" : "settings.secret.notSet"),
                required: field.required && !field.secret.set,
              }
            : {})}
          type={HTML_TYPE[field.input] ?? "text"}
          inputMode={
            field.input === "number" || field.input === "money" || field.input === "percent" ? "decimal" : undefined
          }
          value={text}
          onChange={(event) => onChange(field.path, event.target.value)}
          className={CONTROL}
        />
      );
  }
}

const SUFFIX: Partial<Record<string, string>> = { percent: "%" };

export function SettingsFields({ fields, values, errors, onChange }: Props) {
  const { t } = useTranslation();
  return (
    <>
      {fields.map((field) =>
        field.kind === "group" ? (
          <fieldset key={field.path} className="flex flex-col gap-grid border-hairline p-card">
            <legend className="px-1 text-sm">{field.label}</legend>
            {field.help ? <p className="text-sm text-text-muted">{field.help}</p> : null}
            <SettingsFields fields={field.fields} values={values} errors={errors} onChange={onChange} />
          </fieldset>
        ) : (
          <div key={field.path} className="flex flex-col gap-1">
            <label htmlFor={field.path} className="text-sm">
              {field.label}
              {field.required ? " *" : ""}
              {SUFFIX[field.input] ? ` (${SUFFIX[field.input]})` : ""}
            </label>
            <Control field={field} values={values} errors={errors} onChange={onChange} />
            {field.secret?.set ? (
              <label className="flex items-center gap-2 text-sm text-text-muted">
                <input
                  type="checkbox"
                  name={clearKey(field.path)}
                  checked={values[clearKey(field.path)] === true}
                  onChange={checkedChange(onChange, clearKey(field.path))}
                  className="size-4 accent-primary"
                />
                {t("settings.secret.clear")}
              </label>
            ) : null}
            {field.input === "list" ? <p className="text-sm text-text-muted">{t("settings.onePerLine")}</p> : null}
            {field.help ? (
              <p id={`${field.path}-help`} className="text-sm text-text-muted">
                {field.help}
              </p>
            ) : null}
            {errors[field.path] ? (
              <p id={`${field.path}-error`} role="alert" className="text-sm text-bad">
                {t(errors[field.path] as string)}
              </p>
            ) : null}
          </div>
        ),
      )}
    </>
  );
}
