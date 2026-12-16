export {
  CHART_TOKENS,
  type ChartColours,
  cartesianOption,
  chartColours,
  chartOption,
  IDENTITY_COUNT,
  itemRole,
  pieOption,
  sankeyOption,
  treemapOption,
  trendLine,
} from "./chart.ts";
export { FORMATS, type Format, type FormatOptions, formatValue, MISSING } from "./format.ts";
export { ICON_NAMES, ICONS, type Icon, type IconName, iconFor, isIconName } from "./icons.ts";
export { IDENTITY_HUES, TOKENS, type TokenKind } from "./tokens.ts";

export const packageName = "@tansuhq/ui";

/** This package's version, which a custom page's `ui.sdk` range is checked against (ADR 0023); a test keeps it equal to package.json. */
export const VERSION = "0.0.0";
