import type { PageFilter } from "@tansuhq/ui/spec";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { CONTROL, useLoadedOptions } from "./Form.tsx";
import { type FilterValues, isMonth } from "./filter-logic.ts";
import { type ShownOptions, selectChoices } from "./form-logic.ts";

type OnChange = (ref: string, value: string) => void;

/**
 * What a month input does as the user types: a whole month applies at once.
 * Anything else stays a draft, dropped when the user leaves the input, unless
 * they emptied it, which clears that end of the range.
 */
export function monthEvents(
  draft: string | null,
  setDraft: (text: string | null) => void,
  commit: (v: string) => void,
) {
  return {
    onChange: (text: string) => {
      // Typing a year in a native input passes through 0002, 0020 and 0203.
      const whole = isMonth(text) && text >= "1000";
      setDraft(whole ? null : text);
      if (whole) commit(text);
    },
    onBlur: () => {
      setDraft(null);
      if (draft === "") commit("");
    },
  };
}

function MonthInput({ id, value, commit }: { id: string; value: string; commit: (value: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const events = monthEvents(draft, setDraft, commit);
  return (
    <input
      id={id}
      type="month"
      placeholder="YYYY-MM"
      value={draft ?? value}
      onChange={(event) => events.onChange(event.target.value)}
      onBlur={events.onBlur}
      className={CONTROL}
    />
  );
}

/** The controls, from the values and the choices: pure, so tests render it as is. */
export function FiltersView({
  filters,
  values,
  options,
  onChange,
}: {
  filters: readonly PageFilter[];
  values: FilterValues;
  options: ShownOptions;
  onChange: OnChange;
}) {
  const { t } = useTranslation();
  const prefix = useId();
  return (
    <search className="flex flex-wrap items-end gap-grid">
      {filters.map((filter) =>
        filter.input === "month-range" ? (
          <fieldset key={filter.id} className="flex min-w-0 flex-wrap items-end gap-2">
            <legend className="sr-only">{t(filter.label ?? "blocks.filters.period")}</legend>
            {(["from", "to"] as const).map((end) => {
              const ref = `${filter.id}.${end}`;
              return (
                <div key={end} className="flex flex-col gap-1">
                  <label htmlFor={`${prefix}-${ref}`} className="text-sm text-text-muted">
                    {t(`blocks.filters.${end}`)}
                  </label>
                  <MonthInput
                    id={`${prefix}-${ref}`}
                    value={values[ref] ?? ""}
                    commit={(value) => onChange(ref, value)}
                  />
                </div>
              );
            })}
          </fieldset>
        ) : (
          <div key={filter.id} className="flex flex-col gap-1">
            <label htmlFor={`${prefix}-${filter.id}`} className="text-sm text-text-muted">
              {t(filter.label)}
            </label>
            <select
              id={`${prefix}-${filter.id}`}
              value={values[`${filter.id}.value`] ?? ""}
              onChange={(event) => onChange(`${filter.id}.value`, event.target.value)}
              className={CONTROL}
            >
              <option value="">{t("blocks.filters.all")}</option>
              {(options[filter.id] ?? []).map((option) => (
                <option key={String(option.value)} value={String(option.value)}>
                  {option.translate ? t(option.label) : option.label}
                </option>
              ))}
            </select>
          </div>
        ),
      )}
    </search>
  );
}

/** A page's filters, with the choices that come from the plugin loaded through the page's scope. */
export function FiltersBar({
  plugin,
  filters,
  values,
  onChange,
}: {
  plugin: string;
  filters: readonly PageFilter[];
  values: FilterValues;
  onChange: OnChange;
}) {
  const fields = filters.flatMap((filter) =>
    filter.input === "select" ? [{ name: filter.id, input: filter.input, options: filter.options }] : [],
  );
  const { options } = selectChoices({ fields }, useLoadedOptions(plugin, { fields }));
  return <FiltersView filters={filters} values={values} options={options} onChange={onChange} />;
}
