import {
  columnsOf,
  type DatasetId,
  datasetOf,
  type Field,
  type FieldSource,
  isWide,
  type LongMapping,
  type Mapping,
  type Notation,
  wordsIn,
} from "@tansuhq/sdk/tabular";
import type { Translate } from "../page-strings.ts";
import { Check, Choice, CONTROL, Labelled } from "./controls.tsx";
import { type Frame, remap, type Table, unmapped, withField, withWord } from "./draft.ts";
import { WideColumns } from "./WideColumns.tsx";

// The wizard's questions: what the table holds, where its header is, which
// column fills which field, how it writes numbers and days. It keeps no
// state: every answer is a new mapping for `onChange`.

/** More words than this in a column of codes, and the column is not one. */
const MAX_WORDS = 30;
/** Rows offered as the header. */
const HEADER_ROWS = 30;

// What a field's select holds besides columns. No header can be equal to it: they are trimmed.
const NOTHING = "";
const SAME = " same";
const TAB = " tab";

type FieldProps = {
  name: string;
  field: Field;
  table: Table;
  mapping: LongMapping;
  monthTab: boolean;
  t: Translate;
  onChange: Change;
};
type Change = (mapping: Mapping) => void;

const choiceLabel = (t: Translate, dataset: DatasetId, code: string) => t(`mapping:choices.${dataset}.${code}`);

function FieldEditor({ name, field, table, mapping, monthTab, t, onChange }: FieldProps) {
  const { dataset, headerRow, fields } = mapping;
  const source: FieldSource | undefined = fields[name];
  const label = t(`mapping:fields.${dataset}.${name}`);
  const choices = (field.choices ?? []).map((code) => ({ value: code, label: choiceLabel(t, dataset, code) }));
  const fixable = field.kind === "text" || field.kind === "choice";
  const change = (value: string) => {
    if (value === NOTHING) onChange(withField(mapping, name, null));
    else if (value === SAME) onChange(withField(mapping, name, { value: field.choices?.[0] ?? label }));
    else if (value === TAB) onChange(withField(mapping, name, { tab: "month" }));
    else onChange(withField(mapping, name, { column: value }));
  };
  const columns = columnsOf(table[headerRow - 1] ?? []).map((column) => ({ value: column.name, label: column.name }));
  const value = !source ? NOTHING : "column" in source ? source.column : "tab" in source ? TAB : SAME;
  // A stored mapping may name a column this table no longer has.
  const gone = source && "column" in source && !columns.some((column) => column.value === value);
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
          ...(value === TAB || (monthTab && (field.kind === "date" || field.kind === "month"))
            ? [{ value: TAB, label: t("mapping:tabMonth") }]
            : []),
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
  monthTab = false,
  t,
  onChange,
}: {
  table: Table;
  mapping: Mapping;
  /** The datasets on offer; one alone is not a question. */
  datasets: readonly DatasetId[];
  usual: Notation;
  /** The table's tab is named as a month, which a row may take. */
  monthTab?: boolean;
  t: Translate;
  onChange: Change;
}) {
  const { dataset, notation } = mapping;
  const missing = unmapped(mapping);
  const heads = table.slice(0, HEADER_ROWS).map((row, index) => ({
    value: String(index + 1),
    label: `${index + 1}: ${row
      .map((cell) => String(cell ?? "").trim())
      .filter(Boolean)
      .join(" · ")
      .slice(0, 80)}`,
  }));
  const again = (part: Partial<Frame>) => onChange(remap(table, { ...mapping, ...part }, usual, monthTab));
  const nameOf = (name: string) =>
    mapping.shape === "long"
      ? t(`mapping:fields.${dataset}.${name}`)
      : name === "columns" || name === "month"
        ? t(`mapping:${mapping.shape === "block" ? "block." : ""}${name}`)
        : name;
  const write = (part: Partial<Notation>) => onChange({ ...mapping, notation: { ...notation, ...part } });
  return (
    <div className="flex flex-col gap-grid">
      <div className="grid gap-grid sm:grid-cols-2">
        {datasets.length > 1 ? (
          <Choice
            label={t("mapping:dataset")}
            value={dataset}
            options={datasets.map((id) => ({ value: id, label: t(`mapping:datasets.${id}`) }))}
            onChange={(id) => again({ dataset: id as DatasetId })}
          />
        ) : null}
        {isWide(dataset) ? (
          <Choice
            label={t("mapping:shape")}
            value={mapping.shape}
            options={[
              { value: "long", label: t("mapping:shapes.long") },
              { value: "wide", label: t(`mapping:shapes.wide.${dataset}`) },
              { value: "block", label: t(`mapping:shapes.block.${dataset}`) },
            ]}
            onChange={(shape) => again({ shape: shape as Mapping["shape"] })}
          />
        ) : null}
        {mapping.shape === "block" ? null : (
          <Choice
            label={t("mapping:headerRow")}
            value={String(mapping.headerRow)}
            options={heads}
            onChange={(row) => again({ headerRow: Number(row) })}
          />
        )}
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
      {mapping.shape !== "long" ? (
        <WideColumns
          {...{ table, mapping, monthTab, t, onChange }}
          onHeaderRows={(headerRows) => again({ headerRows })}
        />
      ) : (
        <fieldset className="grid gap-grid sm:grid-cols-2 lg:grid-cols-3">
          <legend className="pb-2 text-sm text-text-muted">{t("mapping:fillers")}</legend>
          {Object.entries(datasetOf(dataset).fields).map(([name, field]) => (
            <FieldEditor key={`${dataset} ${name}`} {...{ name, field, table, mapping, monthTab, t, onChange }} />
          ))}
        </fieldset>
      )}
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
          {t("mapping:unmapped", { fields: missing.map(nameOf).join(", ") })}
        </p>
      ) : null}
    </div>
  );
}
