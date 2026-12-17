import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TOKENS } from "@tansuhq/ui";
import { describe, expect, it } from "vitest";
import { main } from "../src/main.ts";
import {
  checkTheme,
  contrastRatio,
  FONT_MAX_BYTES,
  FONTS_MAX_BYTES,
  parseColour,
  parseThemeCss,
} from "../src/theme.ts";

const root = join(import.meta.dirname, "..", "..", "..");
const defaultTheme = join(root, "themes", "default");

/** A copy of the default theme with `theme.css` rewritten by `edit`. */
function variant(edit: (css: string) => string, palette?: unknown) {
  const dir = join(mkdtempSync(join(tmpdir(), "tansu-theme-")), "theme");
  cpSync(defaultTheme, dir, { recursive: true });
  writeFileSync(join(dir, "theme.css"), edit(readFileSync(join(dir, "theme.css"), "utf8")));
  if (palette !== undefined) writeFileSync(join(dir, "palette.json"), JSON.stringify(palette));
  return dir;
}

const messages = (dir: string) => checkTheme(dir).map((problem) => problem.message);

/** WOFF2's signature, then `size - 4` zero bytes: enough for the checks, which read the header only. */
const woff2 = (size = 64) => {
  const bytes = new Uint8Array(size);
  bytes.set([0x77, 0x4f, 0x46, 0x32]);
  return bytes;
};

/**
 * The default theme with `fonts` (path → bytes) written and declared in the
 * manifest, an @font-face for each, and a licence beside them unless `licence` is false.
 */
function withFonts(fonts: Record<string, Uint8Array>, { licence = true, faces = Object.keys(fonts) } = {}) {
  const face = (path: string) => `@font-face {\n  font-family: "F";\n  src: url("./${path}") format("woff2");\n}\n`;
  const dir = variant((css) => faces.map(face).join("") + css);
  mkdirSync(join(dir, "fonts"), { recursive: true });
  for (const [path, bytes] of Object.entries(fonts)) writeFileSync(join(dir, path), bytes);
  if (licence) writeFileSync(join(dir, "fonts", "OFL.txt"), "SIL Open Font License 1.1\n");
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  pkg.tansu.theme.fonts = Object.keys(fonts);
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  return dir;
}

describe("contrastRatio (WCAG 2.2)", () => {
  it("reproduces known ratios", () => {
    const ratio = (a: string, b: string) =>
      Math.round(contrastRatio(parseColour(a) as never, parseColour(b) as never) * 100) / 100;
    expect(ratio("#000000", "#ffffff")).toBe(21);
    expect(ratio("#ffffff", "#000")).toBe(21);
    expect(ratio("#777777", "#ffffff")).toBe(4.48);
    expect(ratio("#767676", "#ffffff")).toBe(4.54);
    expect(ratio("rgb(0 0 255)", "#ffffff")).toBe(8.59);
    expect(ratio("#949494", "#fff")).toBe(3.03);
    expect(ratio("#abcdef", "#abcdef")).toBe(1);
  });

  it("parses opaque hex and rgb colours only", () => {
    expect(parseColour("#fff")).toEqual([255, 255, 255]);
    expect(parseColour("#11223344")).toBeNull();
    expect(parseColour("#112233ff")).toEqual([17, 34, 51]);
    expect(parseColour("rgb(10, 20, 30)")).toEqual([10, 20, 30]);
    expect(parseColour("rgb(10 20 30 / 0.5)")).toBeNull();
    expect(parseColour("red")).toBeNull();
    expect(parseColour("#ggg")).toBeNull();
  });
});

describe("parseThemeCss", () => {
  it("reads :root as light and the dark block over it", () => {
    const { modes, problems } = parseThemeCss(
      ':root { --color-text: #111; --radius-sm: 0; } /* note */ :root[data-mode="dark"] { --color-text: #eee; }',
    );
    expect(problems).toEqual([]);
    expect(modes.light.get("--color-text")).toBe("#111");
    expect(modes.dark.get("--color-text")).toBe("#eee");
    expect(modes.dark.get("--radius-sm")).toBe("0");
  });

  it("refuses anything but custom properties in the two blocks and local @font-face", () => {
    const { problems } = parseThemeCss(`
      @import "x.css";
      body { color: red; }
      :root { color: red; --a: url(https://example.org/x.png); }
      @font-face { font-family: X; src: url("fonts/x.woff2") format("woff2"); }
      @font-face { font-family: Y; src: url("https://example.org/y.woff2"); }
      @font-face { font-family: Z; src: url("../z.woff2"); }
      :root {
    `);
    expect(problems).toEqual([
      "@import is not allowed",
      'selector body is not allowed: only :root, :root[data-mode="dark"] and @font-face',
      ":root: color is not a custom property",
      ":root: --a uses url(), which a theme may use only for its own fonts",
      "@font-face: url(https://example.org/y.woff2) is not a file under fonts/",
      "@font-face: url(../z.woff2) is not a file under fonts/",
      "a block is not closed",
    ]);
  });
});

describe("checkTheme", () => {
  it("passes the default theme: every token in both modes, every contrast pair, the palette", () => {
    expect(checkTheme(defaultTheme)).toEqual([]);
  });

  it("names a token missing from a mode, and a value that does not parse", () => {
    const dir = variant((css) =>
      css.replace("  --color-focus: #1a1a1a;\n", "").replace("--space-card: 16px", "--space-card: wide"),
    );
    expect(messages(dir)).toEqual([
      "light: --color-focus is missing",
      "light: --space-card is not a length: wide",
      "dark: --space-card is not a length: wide",
    ]);
  });

  it("names every contrast pair below its minimum, with the ratio", () => {
    const dir = variant((css) =>
      css
        .replace("--color-text-muted: #ababab", "--color-text-muted: #666666")
        .replace("--color-id-9: #868686", "--color-id-9: #bbbbbb"),
    );
    expect(messages(dir)).toEqual([
      "light: --color-id-9 on --color-surface is 1.91:1, needs 3:1",
      "dark: --color-text-muted on --color-background is 3.26:1, needs 4.5:1",
      "dark: --color-text-muted on --color-surface is 2.96:1, needs 4.5:1",
      "dark: --color-text-muted on --color-surface-raised is 2.63:1, needs 4.5:1",
      "dark: --color-text-muted on --color-surface-sunken is 3.38:1, needs 4.5:1",
    ]);
  });

  it("checks the palette's chart values for each mode", () => {
    const dir = variant((css) => css, {
      light: { axisLine: "#555", gridLine: "#ddd", tooltipBackground: "#fff", areaOpacity: 2 },
    });
    expect(messages(dir)).toEqual([
      "light: areaOpacity is a number from 0 to 1",
      "dark: the palette has no dark entry",
    ]);
  });

  it("knows every token of @tansuhq/ui", () => {
    const css = readFileSync(join(root, "packages", "ui", "src", "tokens.css"), "utf8");
    for (const token of TOKENS.keys()) expect(css, token).toContain(`var(${token})`);
  });
});

describe("checkTheme fonts", () => {
  it("passes WOFF2 fonts with a licence beside them, each used by an @font-face", () => {
    expect(messages(withFonts({ "fonts/sans.woff2": woff2(), "fonts/display.woff2": woff2() }))).toEqual([]);
  });

  it("refuses a format other than WOFF2, by extension and by signature", () => {
    const ttf = new Uint8Array([0, 1, 0, 0, 0, 0]);
    expect(messages(withFonts({ "fonts/sans.ttf": ttf, "fonts/fake.woff2": ttf }))).toEqual([
      "fonts/sans.ttf: only WOFF2 fonts are allowed",
      "fonts/fake.woff2: not a WOFF2 file",
    ]);
  });

  it("asks for a licence file next to the fonts", () => {
    expect(messages(withFonts({ "fonts/sans.woff2": woff2() }, { licence: false }))).toEqual([
      "fonts/: no licence file next to the fonts (LICENSE or OFL.txt)",
    ]);
  });

  it("limits each font and all of them together", () => {
    expect(messages(withFonts({ "fonts/big.woff2": woff2(FONT_MAX_BYTES + 1) }))).toEqual([
      `fonts/big.woff2: ${FONT_MAX_BYTES + 1} bytes, a font may have at most ${FONT_MAX_BYTES}`,
    ]);
    const five = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`fonts/f${n}.woff2`, woff2(FONT_MAX_BYTES)] as const));
    expect(messages(withFonts(five))).toEqual([
      `${5 * FONT_MAX_BYTES} bytes in all, a theme's fonts may have at most ${FONTS_MAX_BYTES}`,
    ]);
  });

  it("refuses an @font-face url that theme.fonts does not declare", () => {
    expect(
      messages(withFonts({ "fonts/sans.woff2": woff2() }, { faces: ["fonts/sans.woff2", "fonts/other.woff2"] })),
    ).toEqual(["@font-face: url(./fonts/other.woff2) is not in theme.fonts"]);
  });
});

describe("tansu theme check", () => {
  it("prints valid for a good theme and each problem for a bad one", () => {
    const out: string[] = [];
    const err: string[] = [];
    expect(
      main(
        ["theme", "check", defaultTheme],
        (line) => out.push(line),
        (line) => err.push(line),
      ),
    ).toBe(0);
    expect(out).toEqual([`${defaultTheme}: valid`]);
    const bad = variant((css) => css.replace("--color-text: #1a1a1a", "--color-text: #eeeeee"));
    expect(
      main(
        ["theme", "check", bad],
        () => {},
        (line) => err.push(line),
      ),
    ).toBe(1);
    expect(err[0]).toMatch(/theme\.css: light: --color-text on --color-background is/);
  });

  it("reports a theme whose manifest is invalid", () => {
    const dir = variant((css) => css);
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    pkg.tansu.theme.css = "missing.css";
    writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
    const err: string[] = [];
    expect(
      main(
        ["theme", "check", dir],
        () => {},
        (line) => err.push(line),
      ),
    ).toBe(1);
    expect(err.join("\n")).toMatch(/tansu\.theme\.css: missing\.css: not found/);
  });
});
