#!/usr/bin/env node
// Rule 18 (docs/architecture/rules-registry.md, docs/theming.md): components
// use theme tokens only. Scans the shell, @tansuhq/ui and the standard
// plugins' sources for hex colours and colour functions, radius classes or
// declarations with a fixed value, and shadows that are not the tokens'.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SIDES = "(?:-(?:t|r|b|l|s|e|tl|tr|br|bl|ss|se|es|ee))?";
const RULES = [
  ["hex colour", /(?<![\w&])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g],
  ["colour function", /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/g],
  // Only rounded-sm, -md and -lg exist: they are the tokens.
  [
    "radius class",
    new RegExp(`\\brounded${SIDES}-(?:\\[[^\\]]*\\]|\\([^)]*\\)|none|xs|xl|[2-4]xl|full)(?![\\w-])`, "g"),
  ],
  ["inline radius", /\b(?:borderRadius|border-radius)\s*:\s*(?!\s*["'`]?var\()[^;,}\n]+/g],
  ["shadow class", /\bshadow-(?:\[[^\]]*\]|\([^)]*\)|2xs|xs|2xl|inner)(?![\w-])/g],
  ["inline shadow", /\b(?:boxShadow|box-shadow)\s*:\s*(?!\s*["'`]?(?:var\(|none\b))[^;,}\n]+/g],
];

/** Every forbidden pattern in `source`, by line. */
export function tokenViolations(source) {
  const found = [];
  source.split("\n").forEach((text, index) => {
    for (const [rule, pattern] of RULES)
      for (const match of text.matchAll(pattern)) found.push({ line: index + 1, rule, text: match[0].trim() });
  });
  return found;
}

const COMPONENT = /\.(?:[cm]?[jt]sx?|css)$/;

function walk(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : walk(path);
    return entry.isFile() && COMPONENT.test(entry.name) ? [path] : [];
  });
}

/** The shell's and @tansuhq/ui's sources, and each standard plugin's src/. */
export function componentFiles(root) {
  const plugins = join(root, "plugins");
  const pluginSources = existsSync(plugins)
    ? readdirSync(plugins, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(plugins, entry.name, "src"))
    : [];
  return [join(root, "apps", "web", "src"), join(root, "packages", "ui", "src"), ...pluginSources].flatMap(walk).sort();
}

export function checkTokens(root) {
  return componentFiles(root).flatMap((file) =>
    tokenViolations(readFileSync(file, "utf8")).map(
      ({ line, rule, text }) => `${relative(root, file)}:${line}: ${rule} (${text})`,
    ),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv[2] ?? join(import.meta.dirname, ".."));
  const problems = checkTokens(root);
  for (const problem of problems) console.error(`${problem}: use a theme token (rule 18)`);
  if (problems.length > 0) process.exitCode = 1;
  else console.log(`tokens: ${componentFiles(root).length} component files use tokens only`);
}
