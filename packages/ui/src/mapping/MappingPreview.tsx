import { type DatasetId, datasetOf, type MappedTable, type Problem } from "@tansuhq/sdk/tabular";
import { type FormatOptions, formatValue, MISSING } from "../format.ts";
import type { Translate } from "../page-strings.ts";

// What a mapping makes of its table: the rows as they will be stored, and
// the ones that will not be, with the reason.

const SHOWN = 10;
const CELL = "px-2 py-1 align-top";

type Values = Readonly<Record<string, unknown>>;

/** One field of a mapped row, as the user reads it. */
export function shown(dataset: DatasetId, name: string, values: Values, format: FormatOptions, t: Translate): string {
  const field = datasetOf(dataset).fields[name];
  // A trade's instrument is a field of its own in the contract.
  const value = values[name] ?? (values.instrument as Values | undefined)?.[name];
  if (value === undefined || value === null) return MISSING;
  switch (field?.kind) {
    case "money":
    case "number":
      return formatValue(field.kind, value, format);
    case "month":
      return formatValue("month", value, format);
    case "date":
      return values.precision === "month"
        ? formatValue("month", String(value).slice(0, 7), format)
        : formatValue("date", value, format);
    case "choice":
      return t(`mapping:choices.${dataset}.${value}`);
    default:
      return String(value);
  }
}

/** The rows left out, and why; `count` when the list is only the first of them. */
export function ProblemList({
  dataset,
  problems,
  count = problems.length,
  t,
}: {
  dataset: DatasetId;
  problems: readonly Problem[];
  count?: number;
  t: Translate;
}) {
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="text-bad">{t("mapping:problems", { count: String(count) })}</p>
      <ul className="list-disc ps-5">
        {problems.slice(0, SHOWN).map(({ line, tab = "", field, problem, text, column = "" }) => (
          <li key={`${tab} ${line} ${field} ${column}`}>
            {tab ? `${tab} · ` : ""}
            {t(`mapping:problem.${problem}`, {
              line: String(line),
              field: column || t(`mapping:fields.${dataset}.${field}`),
              text,
            })}
          </li>
        ))}
      </ul>
      {count > SHOWN ? <p>{t("mapping:more", { count: String(count - SHOWN) })}</p> : null}
    </div>
  );
}

export function MappingPreview({
  dataset,
  mapped,
  format,
  t,
}: {
  dataset: DatasetId;
  mapped: MappedTable;
  format: FormatOptions;
  t: Translate;
}) {
  const { rows, problems, skipped, noColumn, newColumns } = mapped;
  if (noColumn.length > 0)
    return (
      <p role="alert" className="text-sm text-bad">
        {t("mapping:noColumn", { columns: noColumn.join(", ") })}
      </p>
    );
  const fields = Object.keys(datasetOf(dataset).fields).filter((name) =>
    rows.some(({ values }) => shown(dataset, name, values, format, t) !== MISSING),
  );
  const number = (name: string) => ["money", "number"].includes(datasetOf(dataset).fields[name]?.kind ?? "");
  return (
    <div className="flex flex-col gap-2">
      <p role="status" className="text-sm">
        {t("mapping:ready", { count: String(rows.length) })}
        {skipped > 0 ? ` ${t("mapping:skipped", { count: String(skipped) })}` : ""}
      </p>
      {rows.length > 0 ? (
        <div className="relative overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">{t("mapping:preview")}</caption>
            <thead>
              <tr>
                {fields.map((name) => (
                  <th
                    key={name}
                    scope="col"
                    className={`${CELL} font-normal text-text-muted ${number(name) ? "text-end" : "text-start"}`}
                  >
                    {t(`mapping:fields.${dataset}.${name}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, SHOWN).map(({ externalId, values }) => (
                <tr key={externalId}>
                  {fields.map((name) => (
                    <td key={name} className={`${CELL} ${number(name) ? "tabular text-end whitespace-nowrap" : ""}`}>
                      {shown(dataset, name, values, format, t)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {newColumns.length > 0 ? (
        <p className="text-sm">{t("mapping:newColumns", { columns: newColumns.join(", ") })}</p>
      ) : null}
      {problems.length > 0 ? <ProblemList {...{ dataset, problems, t }} /> : null}
    </div>
  );
}
