#!/usr/bin/env node
// Rule 17 (docs/architecture/rules-registry.md): every UI string has an `en`
// and an `it` entry. Checks the shell's namespace (apps/web/src/locales), the
// mapping wizard's (packages/ui/src/mapping/locales) and each standard plugin's `locales` directory: the same keys on both sides,
// string values, and every plural form the language uses (CLDR, through
// Intl.PluralRules): `_one`/`_other` in English, plus `_many` in Italian.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const LANGUAGES = ["en", "it"];
const PLURAL = /^(.*)_(zero|one|two|few|many|other)$/;

function flatten(value, prefix, out, problems, language) {
  for (const [key, item] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof item === "object" && item !== null && !Array.isArray(item)) flatten(item, path, out, problems, language);
    else {
      if (typeof item !== "string") problems.push(`${language}: ${path} is not a string`);
      out.push(path);
    }
  }
  return out;
}

/** Keys split into plain ones and plural bases with their forms. */
function shape(strings, language, problems) {
  const plain = new Set();
  const plurals = new Map();
  for (const key of flatten(strings, "", [], problems, language)) {
    const match = PLURAL.exec(key);
    if (!match) plain.add(key);
    else plurals.set(match[1], [...(plurals.get(match[1]) ?? []), match[2]]);
  }
  return { plain, plurals };
}

/** Every difference between the languages of one namespace, as messages. */
export function compareLocales(byLanguage) {
  const problems = [];
  const shapes = Object.fromEntries(
    Object.entries(byLanguage).map(([language, strings]) => [language, shape(strings, language, problems)]),
  );
  for (const [language, { plain, plurals }] of Object.entries(shapes)) {
    const forms = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
    for (const [base, has] of plurals) {
      const extra = has.filter((form) => !forms.includes(form));
      for (const form of extra)
        problems.push(`${language}: ${base} has a ${form} form, which ${language} does not use`);
      if (forms.some((form) => !has.includes(form)))
        problems.push(`${language}: ${base} needs the forms ${[...forms].sort(byCldr).join(", ")}`);
    }
    for (const [other, theirs] of Object.entries(shapes)) {
      if (other === language) continue;
      for (const key of theirs.plain) if (!plain.has(key)) problems.push(`${language}: missing ${key}`);
      for (const base of theirs.plurals.keys())
        if (!plurals.has(base)) problems.push(`${language}: missing ${base}${plain.has(base) ? " (plural)" : ""}`);
    }
  }
  return problems;
}

const CLDR_ORDER = ["zero", "one", "two", "few", "many", "other"];
const byCldr = (a, b) => CLDR_ORDER.indexOf(a) - CLDR_ORDER.indexOf(b);

/** The shell's namespace, the mapping wizard's, then each standard plugin that declares `locales`. */
export function localeDirs(root) {
  const dirs = [
    { namespace: "tansu", dir: join(root, "apps", "web", "src", "locales") },
    { namespace: "mapping", dir: join(root, "packages", "ui", "src", "mapping", "locales") },
  ];
  const plugins = join(root, "plugins");
  if (!existsSync(plugins)) return dirs;
  for (const entry of readdirSync(plugins, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const pkg = join(plugins, entry.name, "package.json");
    if (!entry.isDirectory() || !existsSync(pkg)) continue;
    const manifest = JSON.parse(readFileSync(pkg, "utf8")).tansu;
    if (manifest?.locales) dirs.push({ namespace: manifest.id, dir: join(plugins, entry.name, manifest.locales) });
  }
  return dirs;
}

export function checkI18n(root) {
  const problems = [];
  for (const { namespace, dir } of localeDirs(root)) {
    const byLanguage = {};
    for (const language of LANGUAGES) {
      const file = join(dir, `${language}.json`);
      if (!existsSync(file)) {
        problems.push(`${namespace}: ${language}.json is missing`);
        continue;
      }
      try {
        byLanguage[language] = JSON.parse(readFileSync(file, "utf8"));
      } catch {
        problems.push(`${namespace}: ${language}.json is not valid JSON`);
      }
    }
    if (Object.keys(byLanguage).length === LANGUAGES.length)
      for (const problem of compareLocales(byLanguage)) problems.push(`${namespace}: ${problem}`);
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv[2] ?? join(import.meta.dirname, ".."));
  const problems = checkI18n(root);
  for (const problem of problems) console.error(`i18n: ${problem} (rule 17)`);
  if (problems.length > 0) process.exitCode = 1;
  else console.log(`i18n: ${localeDirs(root).length} namespaces complete in ${LANGUAGES.join(" and ")}`);
}
