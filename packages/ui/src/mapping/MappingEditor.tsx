import {
  columnsOf,
  type DatasetId,
  datasetOf,
  type Field,
  type FieldSource,
  type Mapping,
  type Notation,
  wordsIn,
} from "@tansuhq/sdk/tabular";
import { type ReactNode, useId } from "react";
import type { Translate } from "../page-strings.ts";
import { type Table, unmapped, withField, withHeader, withWord } from "./draft.ts";

// The wizard's questions: what the table holds, where its header is, which
// column fills which field, how it writes numbers and days. It keeps no
// state: every answer is a new mapping for `onChange`.

export const CONTROL = "h-control w-full border-hairline bg-surface px-2 text-base text-text";
/** More words than this in a column of codes, and the column is not one. */
const MAX_WORDS = 30;
/** Rows offered as the header. */
const HEADER_ROWS = 30;

export function Labelled({ label, help, children }: { label: string; help?: string; children(id: string): ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm">
        {label}
      </label>
      {children(id)}
      {help ? <p className="text-sm text-text-muted">{help}</p> : null}
    </div>
  );
}

export type Option = { value: string; label: string };

export function Choice(props: {
  label: string;
  help?: string;
  value: string;
  options: readonly Option[];
  onChange(value: string): void;
}) {
  const { label, value, options, onChange, ...more } = props;
  return (
    <Labelled label={label} {...more}>
      {(id) => (
        <select id={id} value={value} onChange={(event) => onChange(event.currentTarget.value)} className={CONTROL}>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </Labelled>
  );
}

export function Check(props: { label: string; checked: boolean; onChange(checked: boolean): void }) {
  return (
    <label className="flex h-control cursor-pointer items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={props.checked}
        onChange={(event) => props.onChange(event.currentTarget.checked)}
        className="size-5 shrink-0 accent-primary"
      />
      {props.label}
    </label>
  );
}

// What a field's select holds besides columns. No header can be equal to it: they are trimmed.
const NOTHING = "";
const SAME = " same";

type FieldProps = { name: string; field: Field; table: Table; mapping: Mapping; t: Translate; onChange: Change };
type Change = (mapping: Mapping) => void;

const choiceLabel = (t: Translate, dataset: DatasetId, code: string) => t(`mapping:choices.${dataset}.${code}`);

function FieldEditor({ name, field, table, mapping, t, onChange }: FieldProps) {
  const { dataset, headerRow, fields } = mapping;
  const source: FieldSource | undefined = fields[name];
  const label = t(`mapping:fields.${dataset}.${name}`);
  const choices = (field.choices ?? []).map((code) => ({ value: code, label: choiceLabel(t, dataset, code) }));
  const fixable = field.kind === "text" || field.kind === "choice";
  const change = (value: string) => {
    if (value === NOTHING) onChange(withField(mapping, name, null));
    else if (value === SAME) onChange(withField(mapping, name, { value: field.choices?.[0] ?? label }));
    else onChange(withField(mapping, name, { column: value }));
  };
  const columns = columnsOf(table[headerRow - 1] ?? []).map((column) => ({ value: column.name, label: column.name }));
  const value = !source ? NOTHING : "column" in source ? source.column : SAME;
  // A stored mapping may name a column this table no longer has.
  const gone = value !== NOTHING && value !== SAME && !columns.some((column) => column.value === value);
  const words = field.kind === "choice" && source && "column" in source ? wordsIn(table, headerRow, source.column) : [];
  return (
    <div className="flex flex-col gap-2">
      <Choice
        label={`${label}${field.required ? " *" : ""}`}
        value={value}
        onChange={change}
        options={[
          { value: NOTHING, label: t("mapping:nothing") },
          ...(fixable ? [{ value: SAME, label: t("mapping:same") }] : []),
          ...(gone ? [{ value, label: t("mapping:gone", { column: value }) }] : []),
          ...columns,
        ]}
      />
      {source && "value" in source ? (
        field.kind === "choice" ? (
          <Choice
            label={t("mapping:sameValue", { field: label })}
            value={source.value}
            options={choices}
            onChange={(code) => onChange(withField(mapping, name, { value: code }))}
          />
        ) : (
          <Labelled label={t("mapping:sameValue", { field: label })}>
            {(id) => (
              <input
                id={id}
                type="text"
                maxLength={100}
                value={source.value}
                onChange={(event) => onChange(withField(mapping, name, { value: event.currentTarget.value }))}
                className={CONTROL}
              />
            )}
          </Labelled>
        )
      ) : null}
      {words.length > MAX_WORDS ? (
        <p className="text-sm text-bad">{t("mapping:tooManyWords", { count: String(words.length) })}</p>
      ) : (
        words.map((word) => (
          <Choice
            key={word}
            label={t("mapping:word", { word })}
            value={(source && "column" in source && source.words?.[word]) || (codeOf(field, word) ?? NOTHING)}
            options={[{ value: NOTHING, label: t("mapping:nothing") }, ...choices]}
            onChange={(code) => onChange(withWord(mapping, name, word, code))}
          />
        ))
      )}
    </div>
  );
}

/** A word that is already the code needs no translation. */
const codeOf = ({ choices }: Field, word: string) => choices?.find((code) => code === word.trim().toLowerCase());

export function MappingEditor({
  table,
  mapping,
  datasets,
  usual,
  t,
  onChange,
}: {
  table: Table;
  mapping: Mapping;
  /** The datasets on offer; one alone is not a question. */
  datasets: readonly DatasetId[];
  usual: Notation;
  t: Translate;
  onChange: Change;
}) {
  const { dataset, headerRow, notation } = mapping;
  const missing = unmapped(mapping);
  const heads = table.slice(0, HEADER_ROWS).map((row, index) => ({
    value: String(index + 1),
    label: `${index + 1}: ${row
      .map((cell) => String(cell ?? "").trim())
      .filter(Boolean)
      .join(" · ")
      .slice(0, 80)}`,
  }));
  const write = (part: Partial<Notation>) => onChange({ ...mapping, notation: { ...notation, ...part } });
  return (
    <div className="flex flex-col gap-grid">
      <div className="grid gap-grid sm:grid-cols-2">
        {datasets.length > 1 ? (
          <Choice
            label={t("mapping:dataset")}
            value={dataset}
            options={datasets.map((id) => ({ value: id, label: t(`mapping:datasets.${id}`) }))}
            onChange={(id) => onChange(withHeader(table, id as DatasetId, headerRow, usual))}
          />
        ) : null}
        <Choice
          label={t("mapping:headerRow")}
          value={String(headerRow)}
          options={heads}
          onChange={(row) => onChange(withHeader(table, dataset, Number(row), usual))}
        />
        <Choice
          label={t("mapping:decimal")}
          value={notation.decimal}
          options={[
            { value: ",", label: "1.234,56" },
            { value: ".", label: "1,234.56" },
          ]}
          onChange={(decimal) => write({ decimal: decimal as Notation["decimal"] })}
        />
        <Choice
          label={t("mapping:dates")}
          value={notation.dates}
          options={[
            { value: "dmy", label: t("mapping:dmy") },
            { value: "mdy", label: t("mapping:mdy") },
          ]}
          onChange={(dates) => write({ dates: dates as Notation["dates"] })}
        />
      </div>
      <fieldset className="grid gap-grid sm:grid-cols-2 lg:grid-cols-3">
        <legend className="pb-2 text-sm text-text-muted">{t("mapping:columns")}</legend>
        {Object.entries(datasetOf(dataset).fields).map(([name, field]) => (
          <FieldEditor key={`${dataset} ${name}`} {...{ name, field, table, mapping, t, onChange }} />
        ))}
      </fieldset>
      {dataset === "expenses" ? (
        <div className="flex flex-col">
          <Check
            label={t("mapping:flip")}
            checked={mapping.flip === true}
            onChange={(flip) => onChange({ ...mapping, flip, onlyPositive: flip })}
          />
          <Check
            label={t("mapping:onlyPositive")}
            checked={mapping.onlyPositive === true}
            onChange={(onlyPositive) => onChange({ ...mapping, onlyPositive })}
          />
        </div>
      ) : null}
      {missing.length > 0 ? (
        <p role="status" className="text-sm text-bad">
          {t("mapping:unmapped", { fields: missing.map((name) => t(`mapping:fields.${dataset}.${name}`)).join(", ") })}
        </p>
      ) : null}
    </div>
  );
}
