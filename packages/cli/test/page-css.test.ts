import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { describe, expect, it } from "vitest";
import { checkPageCss, stripComments } from "../src/page-css.ts";

const root = join(import.meta.dirname, "..", "..", "..");
const S = '[data-tansu-plugin="demo"]';

/** Compiles a plugin's page stylesheet the way its Vite build does: Tailwind over the sources it names. */
async function build(file: string): Promise<string> {
  const compiler = await compile(readFileSync(file, "utf8"), { base: dirname(file), from: file, onDependency() {} });
  return compiler.build(new Scanner({ sources: compiler.sources }).scan());
}

describe("checkPageCss", () => {
  it("passes scoped utilities, token values, Tailwind's own resets and the at-rules it emits", () => {
    const css = `/*! tailwindcss */
@layer properties{@supports (x:y){*,:before,:after,::backdrop{--tw-ordinal:initial;--tw-numeric-spacing:initial}}}
@layer utilities{
  ${S} .p-7{padding:calc(var(--spacing,.25rem) * 7)}
  ${S} .bg-surface\\/50{background-color:color-mix(in oklab,var(--color-surface) 50%,transparent)}
  [data-tansu-plugin=demo] .hover\\:underline:hover{text-decoration-line:underline}
  @media (width>=40rem){${S} .sm\\:grid{display:grid}}
  ${S} .animate-spin{animation:var(--animate-spin)}
}
@keyframes spin{to{transform:rotate(360deg)}}
@property --tw-ordinal{syntax:"*";inherits:false}`;
    expect(checkPageCss(css, "demo")).toEqual([]);
  });

  it("refuses a rule outside the scope, even one selector of a list, and another plugin's scope", () => {
    expect(
      checkPageCss(
        `body{margin:0} ${S} .a, .b{display:block} [data-tansu-plugin="other"] .c{display:none} [data-tansu-plugin="demo-2"] .d{display:none}`,
        "demo",
      ),
    ).toEqual([
      `selector body is outside ${S}`,
      `selector ${S} .a, .b is outside ${S}`,
      `selector [data-tansu-plugin="other"] .c is outside ${S}`,
      `selector [data-tansu-plugin="demo-2"] .d is outside ${S}`,
    ]);
  });

  it("refuses url(), @import, @font-face and literal colours", () => {
    expect(
      checkPageCss(
        `@import "x.css"; @font-face{font-family:F;src:url(f.woff2)}
${S} .a{background:url(https://example.invalid/x)}
${S} .b{color:#ff0000} ${S} .c{border-color:rgb(1 2 3)} ${S} .d{background-color:red}`,
        "demo",
      ),
    ).toEqual([
      "@import is not allowed",
      "@font-face is not allowed",
      `${S} .a: background uses url()`,
      `${S} .b: color uses the literal colour #ff0000; use a token`,
      `${S} .c: border-color uses the literal colour rgb(; use a token`,
      `${S} .d: background-color uses the literal colour red; use a token`,
    ]);
  });
});

describe("stripComments", () => {
  it("drops every comment, an unclosed one to the end, and stays fast on hostile input", () => {
    expect(stripComments("a/* x */b/**/c/* open")).toBe("abc");
    expect(stripComments("no comments")).toBe("no comments");
    const hostile = `/*${"a/*".repeat(50_000)}`;
    const started = performance.now();
    expect(stripComments(hostile)).toBe("");
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("the greeting consumer's page stylesheet", () => {
  it("holds a class only its page uses, scoped to the plugin, and passes the check", async () => {
    const css = await build(join(root, "plugins", "greeting-consumer", "src", "pages", "pages.css"));
    // The shell's own sources never use tracking-wide: only the page's stylesheet can bring it.
    expect(css).toContain('[data-tansu-plugin="greeting-consumer"] .tracking-wide');
    expect(css).not.toMatch(/:root|preflight/);
    expect(checkPageCss(css, "greeting-consumer")).toEqual([]);
  });
});
