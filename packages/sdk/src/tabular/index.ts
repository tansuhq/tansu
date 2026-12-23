// `@tansuhq/sdk/tabular`: what the connectors for files and sheets share
// (ADR 0008). Rule 32 keeps plugins from importing each other. It has no
// state and no I/O, so a custom page can bundle it too.
export { type Delimiter, decodeText, parseCsv } from "./csv.ts";
export {
  DATASET_IDS,
  DATASETS,
  type Dataset,
  type DatasetId,
  datasetOf,
  type Field,
  type FieldKind,
  isWide,
  WIDE_DATASETS,
  type WideDatasetId,
} from "./datasets.ts";
export { type MappedRow, type MappedTable, mapTable, type Problem } from "./map.ts";
export {
  columnsOf,
  type FieldSource,
  type HeaderColumn,
  headerOf,
  type LongMapping,
  type Mapping,
  MappingSchema,
  type WideColumn,
  type WideMapping,
} from "./mapping.ts";
export { guessFields, guessHeaderRow, guessNotation, guessWide, wordsIn } from "./suggest.ts";
export {
  type Cell,
  isBlank,
  type Notation,
  notationOf,
  type ReadDate,
  type Reading,
  readDate,
  readMoney,
  readMonth,
  readNumber,
  readRate,
} from "./values.ts";
