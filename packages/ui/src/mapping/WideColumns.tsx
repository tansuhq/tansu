import {
  type BlockMapping,
  datasetOf,
  headerOf,
  labelsWithValues,
  WIDE_DATASETS,
  type WideColumn,
  type WideMapping,
} from "@tansuhq/sdk/tabular";
import type { Translate } from "../page-strings.ts";
import { Choice, CONTROL, Labelled } from "./controls.tsx";
import { type Table, withColumn } from "./draft.ts";

// The questions about a table with one row per month, or a block of labels:
// which column or label is the month, and what each of the others is about.

const LEFT_OUT = "";
// No header can be equal to it: they are trimmed.
const TAB = " tab";

export function WideColumns({
  table,
  mapping,
  monthTab,
  t,
  onChange,
  onHeaderRows,
}: {
  table: Table;
  mapping: WideMapping | BlockMapping;
  monthTab: boolean;
  t: Translate;
  onChange(mapping: WideMapping | BlockMapping): void;
  /** Two header rows name the columns anew, so the rest is guessed again. */
  onHeaderRows(headerRows: 1 | 2): void;
}) {
  const { dataset, columns } = mapping;
  const block = mapping.shape === "block";
  const month = mapping.month ?? TAB;
  const { name: nameField, choice, amounts } = WIDE_DATASETS[dataset];
  const { fields, value } = datasetOf(dataset);
  const label = (field: string) => t(`mapping:fields.${dataset}.${field}`);
  const header = (block ? labelsWithValues(table) : headerOf(table, mapping)).map(({ name }) => name);
  // A stored mapping may name columns this table no longer has.
  const all = [
    ...header,
    ...[month, ...Object.keys(columns)].filter((name) => name !== "" && name !== TAB && !header.includes(name)),
  ];
  const option = (name: string) => ({
    value: name,
    label: header.includes(name) ? name : t("mapping:gone", { column: name }),
  });
  const kind = choice ? fields[choice] : undefined;
  const change = (column: string, about: WideColumn, part: { [K in keyof WideColumn]?: string }) => {
    const { name, field = value, choice: chosen } = { ...about, ...part };
    onChange(
      withColumn(mapping, column, { name, ...(field !== value && { field }), ...(chosen && { choice: chosen }) }),
    );
  };
  return (
    <>
      <div className="grid gap-grid sm:grid-cols-2">
        <Choice
          label={t(block ? "mapping:block.month" : "mapping:month")}
          value={month}
          options={[
            ...(month === "" ? [{ value: "", label: t("mapping:nothing") }] : []),
            ...(block && (monthTab || month === TAB) ? [{ value: TAB, label: t("mapping:tabMonth") }] : []),
            ...all.map(option),
          ]}
          onChange={(name) => {
            const { [name]: _month, ...rest } = columns;
            onChange(
              block
                ? { ...mapping, month: name === TAB ? null : name, columns: rest }
                : { ...mapping, month: name, columns: rest },
            );
          }}
        />
        {block ? null : (
          <Choice
            label={t("mapping:headerRows")}
            value={String(mapping.headerRows)}
            options={[
              { value: "1", label: t("mapping:oneRow") },
              { value: "2", label: t("mapping:twoRows") },
            ]}
            onChange={(rows) => onHeaderRows(rows === "2" ? 2 : 1)}
          />
        )}
      </div>
      <fieldset className="flex flex-col gap-grid">
        <legend className="pb-2 text-sm text-text-muted">
          {t(block ? "mapping:block.columns" : "mapping:columns")}
        </legend>
        {all
          .filter((column) => column !== month)
          .map((column) => {
            const about = columns[column];
            return (
              <div key={column} className="grid gap-2 border-hairline p-2 sm:grid-cols-3">
                <Choice
                  label={option(column).label}
                  value={about ? (about.field ?? value) : LEFT_OUT}
                  options={[
                    { value: LEFT_OUT, label: t("mapping:leaveOut") },
                    ...amounts.map((field) => ({ value: field, label: label(field) })),
                  ]}
                  onChange={(field) =>
                    field === LEFT_OUT
                      ? onChange(withColumn(mapping, column, null))
                      : change(column, about ?? { name: column }, { field })
                  }
                />
                {about ? (
                  <Labelled label={label(nameField)}>
                    {(id) => (
                      <input
                        id={id}
                        type="text"
                        maxLength={100}
                        value={about.name}
                        onChange={(event) => change(column, about, { name: event.currentTarget.value })}
                        className={CONTROL}
                      />
                    )}
                  </Labelled>
                ) : null}
                {about && choice && kind && (about.field ?? value) === value ? (
                  <Choice
                    label={`${label(choice)}${kind.required ? " *" : ""}`}
                    value={about.choice ?? ""}
                    options={[
                      { value: "", label: t("mapping:nothing") },
                      ...(kind.choices ?? []).map((code) => ({
                        value: code,
                        label: t(`mapping:choices.${dataset}.${code}`),
                      })),
                    ]}
                    onChange={(code) => change(column, about, { choice: code })}
                  />
                ) : null}
              </div>
            );
          })}
      </fieldset>
    </>
  );
}
