// A plugin's custom-page stylesheet (ADR 0028, docs/plugin-api.md): Tailwind
// utilities nested under the plugin's scope, built against the theme's tokens.
// This check holds what the build is meant to produce: every style rule under
// [data-tansu-plugin="<id>"], no url(), no @import or @font-face, and no
// literal colour, so a page cannot restyle the shell or step outside the
// theme (rule 18). Pages run trusted code, so this guards against accidents,
// not against a hostile plugin.

/** The CSS named colours (CSS Color 4), which an arbitrary value like `bg-[red]` would emit. */
const NAMED_COLOURS = new Set(
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen".split(
    " ",
  ),
);
const HEX = /(?<![\w&-])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/i;
const COLOUR_FUNCTION = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i;
const ALLOWED_AT_RULES = new Set(["layer", "media", "supports", "container", "property", "keyframes"]);

type Rule = { prelude: string; declarations: string[]; children: Rule[] };

/** Skips a quoted string that starts at `i`; returns the index after it. */
function skipString(text: string, i: number): number {
  const quote = text[i];
  let j = i + 1;
  while (j < text.length && text[j] !== quote) j += text[j] === "\\" ? 2 : 1;
  return j + 1;
}

/** `text` without its comments; an unclosed one runs to the end. Linear, with no pattern to backtrack. */
export function stripComments(text: string): string {
  let out = "";
  let from = 0;
  for (;;) {
    const open = text.indexOf("/*", from);
    if (open === -1) return out + text.slice(from);
    out += text.slice(from, open);
    const close = text.indexOf("*/", open + 2);
    if (close === -1) return out;
    from = close + 2;
  }
}

/** A tolerant parse into rules and declarations; enough for compiled Tailwind output. */
function parse(text: string): Rule {
  const source = stripComments(text);
  let i = 0;
  const block = (prelude: string): Rule => {
    const rule: Rule = { prelude, declarations: [], children: [] };
    let start = i;
    while (i < source.length) {
      const char = source[i];
      if (char === '"' || char === "'") {
        i = skipString(source, i);
        continue;
      }
      if (char === "{") {
        const inner = source.slice(start, i).trim();
        i += 1;
        rule.children.push(block(inner));
        start = i;
        continue;
      }
      if (char === ";" || char === "}") {
        const chunk = source.slice(start, i).trim();
        if (chunk) {
          if (chunk.startsWith("@")) rule.children.push({ prelude: chunk, declarations: [], children: [] });
          else rule.declarations.push(chunk);
        }
        i += 1;
        if (char === "}") return rule;
        start = i;
        continue;
      }
      i += 1;
    }
    const rest = source.slice(start).trim();
    if (rest) rule.declarations.push(rest);
    return rule;
  };
  return block("");
}

/** Splits a selector list at its top-level commas. */
function selectors(prelude: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < prelude.length; i += 1) {
    const char = prelude[i];
    if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(prelude.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(prelude.slice(start).trim());
  return parts.filter(Boolean);
}

function literalColour(value: string): string | null {
  const hex = value.match(HEX);
  if (hex) return hex[0];
  const fn = value.match(COLOUR_FUNCTION);
  if (fn) return fn[0];
  for (const word of value.toLowerCase().match(/(?<![\w-])[a-z]+(?![\w-])/g) ?? [])
    if (NAMED_COLOURS.has(word)) return word;
  return null;
}

/** Every problem with `css`, the compiled stylesheet of plugin `pluginId`'s custom pages. */
export function checkPageCss(css: string, pluginId: string): string[] {
  const problems: string[] = [];
  // Plain string tests: the id is a manifest id, but no pattern is built from it.
  const forms = [
    `[data-tansu-plugin="${pluginId}"]`,
    `[data-tansu-plugin='${pluginId}']`,
    `[data-tansu-plugin=${pluginId}]`,
  ];
  const scope = {
    test: (selector: string) =>
      forms.some((form) => selector.startsWith(form) && /^($|[\s>+~:.[#])/.test(selector.slice(form.length))),
  };
  const scope_ = `[data-tansu-plugin="${pluginId}"]`;
  const declarations = (rule: Rule, where: string) => {
    for (const declaration of rule.declarations) {
      const colon = declaration.indexOf(":");
      const property = declaration.slice(0, colon).trim();
      const value = declaration.slice(colon + 1);
      if (/url\(/i.test(value)) problems.push(`${where}: ${property} uses url()`);
      const colour = literalColour(value);
      if (colour) problems.push(`${where}: ${property} uses the literal colour ${colour}; use a token`);
    }
  };
  const walk = (rule: Rule, scoped: boolean, inKeyframes: boolean) => {
    for (const child of rule.children) {
      const at = child.prelude.match(/^@([\w-]+)/)?.[1]?.toLowerCase();
      if (at !== undefined) {
        if (!ALLOWED_AT_RULES.has(at)) {
          problems.push(`@${at} is not allowed`);
          continue;
        }
        if (at === "property") continue;
        walk(child, scoped, at === "keyframes");
        continue;
      }
      if (inKeyframes) {
        declarations(child, `@keyframes ${child.prelude}`);
        continue;
      }
      const resets = child.declarations.every((d) => d.trim().startsWith("--tw-")) && child.children.length === 0;
      const inside = scoped || selectors(child.prelude).every((selector) => scope.test(selector));
      if (!inside && !resets) problems.push(`selector ${child.prelude} is outside ${scope_}`);
      declarations(child, child.prelude);
      walk(child, inside, false);
    }
    if (rule.prelude === "" && rule.declarations.length > 0) problems.push("declarations outside any rule");
  };
  walk(parse(css), false, false);
  return problems;
}
