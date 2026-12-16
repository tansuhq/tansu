// The theming spec's tokens (docs/theming.md, Tokens): public surface of
// @tansuhq/ui. Every theme sets each of them in each mode it declares;
// removing or renaming one is a major change.

export type TokenKind = "colour" | "length" | "font";

const colours = [
  "background",
  "surface",
  "surface-raised",
  "surface-sunken",
  "text",
  "text-muted",
  "ink",
  "border-subtle",
  "primary",
  "primary-text",
  "focus",
  "good",
  "bad",
  "bad-soft",
  "neutral",
  ...Array.from({ length: 9 }, (_, i) => `id-${i + 1}`),
].map((name) => [`--color-${name}`, "colour"] as const);

const lengths = [
  "--radius-sm",
  "--radius-md",
  "--radius-lg",
  "--border-width",
  "--border-width-strong",
  "--border-width-hairline",
  "--shadow-blur",
  "--shadow-sm",
  "--shadow-md",
  "--shadow-lg",
  "--shadow-xl",
  "--press-lift",
  "--press-depth",
  "--space-card",
  "--space-gap",
  "--control-height",
].map((name) => [name, "length"] as const);

/** Every required token and the kind of value it holds. */
export const TOKENS: ReadonlyMap<string, TokenKind> = new Map<string, TokenKind>([
  ...colours,
  ["--shadow-color", "colour"],
  ...lengths,
  ["--font-sans", "font"],
  ["--font-display", "font"],
  ["--font-mono", "font"],
]);

/** The nine identity hues, in the order items take them. */
export const IDENTITY_HUES = Array.from({ length: 9 }, (_, i) => `--color-id-${i + 1}`);
