// `@tansuhq/sdk/tabular`: what the connectors for files and sheets share
// (ADR 0008). Rule 32 keeps plugins from importing each other. It has no
// state and no I/O, so a custom page can bundle it too.
export { type Delimiter, decodeText, parseCsv } from "./csv.ts";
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
