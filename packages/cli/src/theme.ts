import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { PluginManifestSchema } from "@tansuhq/sdk";
import { IDENTITY_HUES, TOKENS, type TokenKind } from "@tansuhq/ui";
import { type Problem, validatePlugin } from "./validate.ts";

// `tansu theme check` (docs/theming.md): a theme is data. theme.css holds
// custom properties in :root (light) and :root[data-mode="dark"], plus
// @font-face for its own fonts, and nothing else; every token parses in every
// declared mode; the spec's contrast pairs meet WCAG 2.2 AA.

export type Rgb = [number, number, number];
type Mode = "light" | "dark";

/** An opaque colour from hex (#rgb, #rrggbb, or with a full alpha) or rgb(); null otherwise. */
export function parseColour(value: string): Rgb | null {
  const text = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(text)?.[1];
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((digit) => digit + digit).join("") : hex;
    if (full.length === 8 && full.slice(6) !== "ff") return null;
    return [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16)) as Rgb;
  }
  const rgb = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/.exec(text);
  if (!rgb) return null;
  const alpha = rgb[4];
  if (alpha !== undefined && alpha !== "1" && alpha !== "100%") return null;
  const channels = rgb.slice(1, 4).map(Number) as Rgb;
  return channels.every((channel) => channel <= 255) ? channels : null;
}

const luminance = ([r, g, b]: Rgb) => {
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
};

/** WCAG 2.2 contrast ratio, 1 to 21. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

const DARK = /^:root\[data-mode=(?:"dark"|'dark'|dark)\]$/;
const FONT_URL = /url\(\s*(["']?)([^"')]*)\1\s*\)/g;

/** The declarations of each mode (dark over light) and every structural problem. */
export function parseThemeCss(text: string): {
  modes: Record<Mode, Map<string, string>>;
  problems: string[];
  /** Every url() of every @font-face, as written. */
  fontUrls: string[];
} {
  const fontUrls: string[] = [];
  const css = text.replace(/\/\*[\s\S]*?\*\//g, "");
  const light = new Map<string, string>();
  const darkOnly = new Map<string, string>();
  const problems: string[] = [];
  let at = 0;
  while (at < css.length) {
    const open = css.indexOf("{", at);
    const head = (open === -1 ? css.slice(at) : css.slice(at, open)).trim();
    if (open === -1) {
      if (head) problems.push(head.startsWith("@import") ? "@import is not allowed" : `unexpected text: ${head}`);
      break;
    }
    const close = css.indexOf("}", open);
    if (close === -1) {
      problems.push("a block is not closed");
      break;
    }
    at = close + 1;
    // Statements before the selector, such as @import, end with a semicolon.
    const statements = head.split(";");
    const selector = (statements.pop() ?? "").replace(/\s+/g, "");
    for (const statement of statements.map((s) => s.trim()).filter(Boolean))
      problems.push(statement.startsWith("@import") ? "@import is not allowed" : `unexpected text: ${statement}`);
    const declarations = css
      .slice(open + 1, close)
      .split(";")
      .map((declaration) => declaration.trim())
      .filter(Boolean)
      .map((declaration) => {
        const colon = declaration.indexOf(":");
        return [declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim()] as const;
      });
    if (selector === "@font-face") {
      for (const [, value] of declarations)
        for (const [, , url = ""] of value.matchAll(FONT_URL)) {
          fontUrls.push(url);
          if (!/^(\.\/)?fonts\/[^/]+(\/[^/]+)*$/.test(url) || url.includes(".."))
            problems.push(`@font-face: url(${url}) is not a file under fonts/`);
        }
      continue;
    }
    const target = selector === ":root" ? light : DARK.test(selector) ? darkOnly : null;
    if (!target) {
      problems.push(`selector ${selector} is not allowed: only :root, :root[data-mode="dark"] and @font-face`);
      continue;
    }
    const name = selector === ":root" ? ":root" : ':root[data-mode="dark"]';
    for (const [property, value] of declarations) {
      if (!property.startsWith("--")) problems.push(`${name}: ${property} is not a custom property`);
      else if (/url\(/i.test(value))
        problems.push(`${name}: ${property} uses url(), which a theme may use only for its own fonts`);
      else target.set(property, value);
    }
  }
  return { modes: { light, dark: new Map([...light, ...darkOnly]) }, problems, fontUrls };
}

const LENGTH = /^(0|-?\d*\.?\d+(px|rem|em))$/;
const valid: Record<TokenKind, (value: string) => boolean> = {
  colour: (value) => parseColour(value) !== null,
  length: (value) => LENGTH.test(value),
  font: (value) => value.length > 0,
};

const SURFACES = ["--color-background", "--color-surface", "--color-surface-raised", "--color-surface-sunken"];
/** The spec's pairs: foreground, background, minimum ratio. */
export const CONTRAST_PAIRS: readonly (readonly [string, string, number])[] = [
  ...["--color-text", "--color-text-muted"].flatMap((text) => SURFACES.map((surface) => [text, surface, 4.5] as const)),
  ["--color-primary-text", "--color-primary", 4.5],
  ...["--color-good", "--color-bad", "--color-neutral", "--color-ink", ...IDENTITY_HUES].map(
    (role) => [role, "--color-surface", 3] as const,
  ),
  ["--color-focus", "--color-background", 3],
  ["--color-focus", "--color-surface", 3],
];

const PALETTE_COLOURS = ["axisLine", "gridLine", "tooltipBackground"];

function checkMode(mode: Mode, values: Map<string, string>): string[] {
  const problems: string[] = [];
  for (const [token, kind] of TOKENS) {
    const value = values.get(token);
    if (value === undefined) problems.push(`${mode}: ${token} is missing`);
    else if (!valid[kind](value))
      problems.push(`${mode}: ${token} is not a ${kind === "colour" ? "colour" : kind}: ${value}`);
  }
  for (const [foreground, background, minimum] of CONTRAST_PAIRS) {
    const a = parseColour(values.get(foreground) ?? "");
    const b = parseColour(values.get(background) ?? "");
    if (!a || !b) continue;
    const ratio = contrastRatio(a, b);
    // Rounded down, so 4.499 never shows as a passing 4.5.
    if (ratio < minimum)
      problems.push(
        `${mode}: ${foreground} on ${background} is ${Math.floor(ratio * 100) / 100}:1, needs ${minimum}:1`,
      );
  }
  return problems;
}

function checkPalette(palette: unknown, modes: readonly Mode[]): string[] {
  const problems: string[] = [];
  for (const mode of modes) {
    const entry = (palette as Record<string, unknown> | null)?.[mode] as Record<string, unknown> | undefined;
    if (typeof entry !== "object" || entry === null) {
      problems.push(`${mode}: the palette has no ${mode} entry`);
      continue;
    }
    for (const key of PALETTE_COLOURS)
      if (typeof entry[key] !== "string" || !parseColour(entry[key] as string))
        problems.push(`${mode}: ${key} is not a colour`);
    const opacity = entry.areaOpacity;
    if (typeof opacity !== "number" || opacity < 0 || opacity > 1)
      problems.push(`${mode}: areaOpacity is a number from 0 to 1`);
  }
  return problems;
}

/** One font file's ceiling: a latin subset of a variable font fits with room to spare. */
export const FONT_MAX_BYTES = 512 * 1024;
/** All of a theme's fonts together. */
export const FONTS_MAX_BYTES = 2 * 1024 * 1024;
const WOFF2_SIGNATURE = [0x77, 0x4f, 0x46, 0x32]; // "wOF2"
const LICENCE_FILE = /^(licen[cs]e|ofl|copying)([.-].*)?$/i;

/** WOFF2 only, within the size limits, a licence file in each fonts folder, and no @font-face url left undeclared. */
function checkFonts(dir: string, fonts: readonly string[], fontUrls: readonly string[]): Problem[] {
  const problems: Problem[] = [];
  let total = 0;
  fonts.forEach((font, i) => {
    const field = `theme.fonts[${i}]`;
    if (!/\.woff2$/i.test(font)) {
      problems.push({ field, message: `${font}: only WOFF2 fonts are allowed` });
      return;
    }
    const bytes = readFileSync(join(dir, font));
    total += bytes.length;
    if (!WOFF2_SIGNATURE.every((byte, at) => bytes[at] === byte))
      problems.push({ field, message: `${font}: not a WOFF2 file` });
    else if (bytes.length > FONT_MAX_BYTES)
      problems.push({ field, message: `${font}: ${bytes.length} bytes, a font may have at most ${FONT_MAX_BYTES}` });
  });
  if (total > FONTS_MAX_BYTES)
    problems.push({
      field: "theme.fonts",
      message: `${total} bytes in all, a theme's fonts may have at most ${FONTS_MAX_BYTES}`,
    });
  for (const folder of new Set(fonts.map((font) => dirname(font)))) {
    if (!readdirSync(join(dir, folder)).some((name) => LICENCE_FILE.test(name)))
      problems.push({
        field: "theme.fonts",
        message: `${folder}/: no licence file next to the fonts (LICENSE or OFL.txt)`,
      });
  }
  const declared = new Set(fonts.map((font) => posix.normalize(font)));
  for (const url of fontUrls)
    if (!declared.has(posix.normalize(url)))
      problems.push({ field: "theme.fonts", message: `@font-face: url(${url}) is not in theme.fonts` });
  return problems;
}

/** Every problem with the theme in `dir`, manifest included. */
export function checkTheme(dir: string): Problem[] {
  const manifestProblems = validatePlugin(dir);
  if (manifestProblems.length > 0) return manifestProblems;
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const manifest = PluginManifestSchema.parse(pkg.tansu);
  if (manifest.kind !== "theme" || !manifest.theme)
    return [{ field: "tansu.kind", message: 'a theme has kind "theme"' }];
  const { css, palette, modes } = manifest.theme;
  const parsed = parseThemeCss(readFileSync(join(dir, css), "utf8"));
  const problems: Problem[] = parsed.problems.map((message) => ({ field: css, message }));
  for (const mode of modes)
    for (const message of checkMode(mode, parsed.modes[mode])) problems.push({ field: css, message });
  let paletteJson: unknown = null;
  try {
    paletteJson = existsSync(join(dir, palette)) ? JSON.parse(readFileSync(join(dir, palette), "utf8")) : null;
  } catch {
    problems.push({ field: palette, message: "not valid JSON" });
  }
  for (const message of checkPalette(paletteJson, modes)) problems.push({ field: palette, message });
  problems.push(...checkFonts(dir, manifest.theme.fonts ?? [], parsed.fontUrls));
  return problems;
}
