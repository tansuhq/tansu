import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { PluginManifestSchema } from "../manifest.ts";
import { tablePrefix } from "../tables.ts";

// Rule 19, docs/architecture/rules-registry.md: a plugin reads and writes
// only its own tables. A static check over the plugin's SQL migrations, its
// tables() and sqliteTable() calls and its sql`` templates. It reads names,
// not meaning: it is a tripwire for the standard plugins, not a sandbox.

export type Finding = { table: string; line: number; clause: string };
export type OwnershipViolation = Finding & { file: string };

type Token = { kind: "word" | "name" | "string" | "punct"; text: string; line: number };

/** Splits SQL into words, quoted names, strings and punctuation; drops comments. */
function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  let line = 1;
  let i = 0;
  const advance = (to: number) => {
    for (let k = i; k < to; k++) if (sql[k] === "\n") line++;
    i = to;
  };
  const until = (close: string, from: number) => {
    const at = sql.indexOf(close, from);
    return at === -1 ? sql.length : at + close.length;
  };
  while (i < sql.length) {
    const char = sql[i] as string;
    const start = line;
    if (/\s/.test(char)) advance(i + 1);
    else if (sql.startsWith("--", i)) advance(until("\n", i));
    else if (sql.startsWith("/*", i)) advance(until("*/", i + 2));
    else if (char === "'") {
      let end = i + 1;
      // '' is an escaped quote inside a string.
      for (;;) {
        end = until("'", end);
        if (sql[end] !== "'" || end >= sql.length) break;
        end++;
      }
      tokens.push({ kind: "string", text: "", line: start });
      advance(end);
    } else if (char === '"' || char === "`" || char === "[") {
      const close = char === "[" ? "]" : char;
      const end = until(close, i + 1);
      tokens.push({ kind: "name", text: sql.slice(i + 1, end - 1), line: start });
      advance(end);
    } else {
      const word = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(sql.slice(i))?.[0];
      if (word) {
        tokens.push({ kind: "word", text: word, line: start });
        advance(i + word.length);
      } else {
        tokens.push({ kind: "punct", text: char, line: start });
        advance(i + 1);
      }
    }
  }
  return tokens;
}

// Words that end a table reference instead of naming its alias.
const CLAUSE_WORDS = new Set(
  (
    "where group order limit having window union intersect except join left right full inner outer cross natural " +
    "on using set values returning select from as indexed not default do"
  ).split(" "),
);

const isWord = (token: Token | undefined, ...words: string[]) =>
  token?.kind === "word" && words.includes(token.text.toLowerCase());
const isPunct = (token: Token | undefined, text: string) => token?.kind === "punct" && token.text === text;
const isName = (token: Token | undefined) => token?.kind === "name" || token?.kind === "word";

/** Names that a WITH clause binds: `name AS (` and `name(columns) AS (`. */
function cteNames(tokens: Token[]): Set<string> {
  const names = new Set<string>();
  tokens.forEach((token, index) => {
    if (!isName(token)) return;
    let next = index + 1;
    if (isPunct(tokens[next], "(")) next = skipParens(tokens, next);
    if (isWord(tokens[next], "as") && isPunct(tokens[next + 1], "(")) names.add(token.text.toLowerCase());
  });
  return names;
}

/** The index after the parenthesis that closes the one at `open`. */
function skipParens(tokens: Token[], open: number): number {
  let depth = 0;
  for (let index = open; index < tokens.length; index++) {
    if (isPunct(tokens[index], "(")) depth++;
    else if (isPunct(tokens[index], ")") && --depth === 0) return index + 1;
  }
  return tokens.length;
}

/** Every table or schema object `sql` names that is not the plugin's. */
export function foreignTablesInSql(sql: string, pluginId: string): Finding[] {
  const prefix = `${tablePrefix(pluginId)}_`;
  const tokens = tokenize(sql);
  const ctes = cteNames(tokens);
  const findings: Finding[] = [];

  /** Reads `[schema.]name` at `index`; returns the index after it. */
  const check = (index: number, clause: string, allowCte = false): number => {
    let at = index;
    if (!isName(tokens[at])) return at;
    if (isPunct(tokens[at + 1], ".") && isName(tokens[at + 2])) at += 2;
    const token = tokens[at] as Token;
    // In FROM and JOIN, a table-valued function such as json_each(...) is not a table.
    if (allowCte && isPunct(tokens[at + 1], "(")) return at + 1;
    const name = token.text.toLowerCase();
    if (!name.startsWith(prefix) && !(allowCte && ctes.has(name)))
      findings.push({ table: token.text, line: token.line, clause });
    return at + 1;
  };

  /** FROM's comma-separated list: tables and subqueries, each with an optional alias. */
  const fromList = (index: number) => {
    let at = index;
    for (;;) {
      at = isPunct(tokens[at], "(") ? skipParens(tokens, at) : check(at, "FROM", true);
      if (isWord(tokens[at], "as")) at += 2;
      else if (
        isName(tokens[at]) &&
        !(tokens[at]?.kind === "word" && CLAUSE_WORDS.has(tokens[at]?.text.toLowerCase() ?? ""))
      )
        at += 1;
      if (!isPunct(tokens[at], ",")) return;
      at += 1;
    }
  };

  const skipIfExists = (index: number) => {
    let at = index;
    if (isWord(tokens[at], "if")) at += isWord(tokens[at + 1], "not") ? 3 : 2;
    return at;
  };

  tokens.forEach((token, index) => {
    if (token.kind !== "word") return;
    const word = token.text.toLowerCase();
    const previous = tokens[index - 1];
    switch (word) {
      case "from":
        fromList(index + 1);
        break;
      case "join":
        if (!isPunct(tokens[index + 1], "(")) check(index + 1, "JOIN", true);
        break;
      case "into":
        check(index + 1, "INSERT");
        break;
      case "update": {
        if (isWord(tokens[index + 1], "of")) break; // a trigger's UPDATE OF column
        if (isWord(previous, "before", "after", "of") || isPunct(previous, ",")) break; // a trigger's event
        if (isWord(previous, "on") || isWord(previous, "do")) break; // ON CONFLICT DO UPDATE, ON UPDATE action
        const at = isWord(tokens[index + 1], "or") ? index + 3 : index + 1;
        check(at, "UPDATE");
        break;
      }
      case "table":
        if (isWord(previous, "create", "temp", "temporary", "alter", "drop", "virtual"))
          check(skipIfExists(index + 1), isWord(previous, "alter", "drop") ? word.toUpperCase() : "CREATE");
        break;
      case "index":
      case "view":
      case "trigger": {
        if (!isWord(previous, "create", "unique", "temp", "temporary", "drop")) break;
        const at = check(skipIfExists(index + 1), isWord(previous, "drop") ? "DROP" : "CREATE");
        if (word === "view") break;
        // CREATE INDEX … ON table, CREATE TRIGGER … ON table.
        for (let next = at; next < tokens.length && !isPunct(tokens[next], ";"); next++)
          if (isWord(tokens[next], "on")) {
            check(next + 1, "ON");
            break;
          }
        break;
      }
      case "rename":
        if (isWord(tokens[index + 1], "to")) check(index + 2, "RENAME");
        break;
      case "references":
        check(index + 1, "REFERENCES");
        break;
    }
  });
  return findings;
}

const lineAt = (text: string, offset: number) => text.slice(0, offset).split("\n").length;

/** Foreign tables in a TypeScript or JavaScript source: tables(), sqliteTable() and sql`` templates. */
export function foreignTablesInSource(source: string, pluginId: string): Finding[] {
  const prefix = `${tablePrefix(pluginId)}_`;
  const findings: Finding[] = [];
  for (const match of source.matchAll(/\btables\(\s*(["'`])([^"'`]+)\1\s*\)/g))
    if (match[2] !== pluginId)
      findings.push({
        table: `${(match[2] as string).replaceAll("-", "_")}_*`,
        line: lineAt(source, match.index),
        clause: "tables()",
      });
  for (const match of source.matchAll(/\bsqliteTable\(\s*(["'`])([^"'`]+)\1/g))
    if (!(match[2] as string).toLowerCase().startsWith(prefix))
      findings.push({ table: match[2] as string, line: lineAt(source, match.index), clause: "sqliteTable()" });
  for (const match of source.matchAll(/\bsql`([^`]*)`/g)) {
    const offset = lineAt(source, match.index) - 1;
    // An unclosed interpolation runs to the end, so the regex reads each character once.
    const sql = (match[1] as string).replaceAll(/\$\{[^}]*(?:\}|$)/g, "?");
    for (const finding of foreignTablesInSql(sql, pluginId)) findings.push({ ...finding, line: finding.line + offset });
  }
  return findings.sort((a, b) => a.line - b.line);
}

const SOURCE = /\.(?:[cm]?[jt]s|tsx|jsx)$/;

async function walk(dir: string): Promise<string[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = await Promise.all(
    entries.map((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === "node_modules" ? [] : walk(path);
      return entry.isFile() ? [path] : [];
    }),
  );
  return files.flat().sort();
}

/**
 * Rule 19 over a plugin package: its migrations and the sources under `src/`.
 * Tests are not scanned: a test may build another plugin's table on purpose.
 */
export async function checkTableOwnership(dir: string): Promise<OwnershipViolation[]> {
  let packageJson: { tansu?: unknown };
  try {
    packageJson = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
  } catch (error) {
    throw new Error(`${dir}: cannot read package.json`, { cause: error });
  }
  const manifest = PluginManifestSchema.parse(packageJson.tansu);
  const name = (path: string) => relative(dir, path).split(sep).join("/");
  const violations: OwnershipViolation[] = [];
  if (manifest.migrations)
    for (const file of await walk(join(dir, manifest.migrations)))
      if (file.endsWith(".sql"))
        for (const finding of foreignTablesInSql(await readFile(file, "utf8"), manifest.id))
          violations.push({ file: name(file), ...finding });
  for (const file of await walk(join(dir, "src")))
    if (SOURCE.test(file) && !file.endsWith(".d.ts"))
      for (const finding of foreignTablesInSource(await readFile(file, "utf8"), manifest.id))
        violations.push({ file: name(file), ...finding });
  return violations;
}
