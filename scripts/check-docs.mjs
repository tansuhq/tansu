#!/usr/bin/env node
// Docs check (rule 4, docs/architecture/rules-registry.md).
// 1. Every relative link and image in every Markdown file resolves, anchors
//    included (GitHub's heading slugs).
// 2. In the agent-facing files (CLAUDE.md, AGENTS.md, .claude/**), every
//    backticked repository path exists. Docs elsewhere may name planned paths
//    in backticks; agent instructions may not.
// 3. The table in docs/operations.md lists the TANSU_* variables that
//    packages/core/src/config.ts reads, and no other.
// docs/history/ holds archived documents and is skipped.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const SKIP_DIRS = new Set([".git", "node_modules", "dist", "coverage", ".turbo"]);
const SKIP_PREFIXES = [`docs${sep}history${sep}`];
const PATH_ROOTS = new Set(["apps", "packages", "plugins", "themes", "docs", "scripts", ".claude", ".github", "test"]);

export function markdownFiles(root) {
  const files = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      const rel = relative(root, full);
      if (SKIP_PREFIXES.some((prefix) => `${rel}${sep}`.startsWith(prefix))) continue;
      if (entry.isDirectory()) visit(full);
      else if (entry.name.endsWith(".md")) files.push(full);
    }
  };
  visit(root);
  return files.sort();
}

export function slugify(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replace(/ /g, "-");
}

// Splits a Markdown file into lines that are not inside fenced code blocks.
function proseLines(text) {
  const lines = text.split("\n");
  const out = [];
  let fence = null;
  lines.forEach((line, index) => {
    const marker = /^\s*(```+|~~~+)/.exec(line);
    if (marker) {
      if (fence === null) fence = marker[1][0];
      else if (marker[1][0] === fence) fence = null;
      return;
    }
    if (fence === null) out.push({ line, number: index + 1 });
  });
  return out;
}

const anchorCache = new Map();
export function anchorsOf(file) {
  if (anchorCache.has(file)) return anchorCache.get(file);
  const anchors = new Set();
  const counts = new Map();
  for (const { line } of proseLines(readFileSync(file, "utf8"))) {
    const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const base = slugify(heading[1]);
      const seen = counts.get(base) ?? 0;
      counts.set(base, seen + 1);
      anchors.add(seen === 0 ? base : `${base}-${seen}`);
    }
    for (const match of line.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) anchors.add(match[1]);
  }
  anchorCache.set(file, anchors);
  return anchors;
}

function linkTargets(line) {
  const withoutCode = line.replace(/`[^`]*`/g, "");
  const targets = [];
  for (const match of withoutCode.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) targets.push(match[1]);
  for (const match of withoutCode.matchAll(/\b(?:src|href)="([^"]+)"/g)) targets.push(match[1]);
  const reference = /^\s*\[[^\]]+\]:\s*(\S+)/.exec(withoutCode);
  if (reference) targets.push(reference[1]);
  return targets;
}

function isExternal(target) {
  return /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//");
}

function checkLink(root, file, target) {
  if (isExternal(target)) return null;
  const [pathPart, anchor] = target.split("#", 2);
  const decoded = decodeURIComponent(pathPart);
  const resolved =
    decoded === "" ? file : decoded.startsWith("/") ? join(root, decoded) : resolve(dirname(file), decoded);
  if (!existsSync(resolved)) return `dead link: ${target}`;
  if (
    anchor &&
    resolved.endsWith(".md") &&
    statSync(resolved).isFile() &&
    !anchorsOf(resolved).has(anchor.toLowerCase())
  ) {
    return `missing anchor: ${target}`;
  }
  return null;
}

export function isAgentFile(rel) {
  return rel === "CLAUDE.md" || rel === "AGENTS.md" || rel.startsWith(`.claude${sep}`);
}

export function pathLike(token) {
  if (/[*<>{}$]|\.\.\.|\s/.test(token) || token.startsWith("/") || token.startsWith("@")) return null;
  const clean = token.replace(/:\d+(-\d+)?$/, "").replace(/\/$/, "");
  const first = clean.split("/")[0];
  if (clean.includes("/") && PATH_ROOTS.has(first)) return clean;
  if (!clean.includes("/") && /^[A-Za-z0-9._-]+\.md$/.test(clean)) return clean;
  return null;
}

const CONFIG = join("packages", "core", "src", "config.ts");
const OPERATIONS = join("docs", "operations.md");

/** The variables the server reads that the table leaves out, and the other way round. */
export function variableProblems(root) {
  if (!existsSync(join(root, CONFIG)) || !existsSync(join(root, OPERATIONS))) return [];
  const names = (file, pattern) =>
    new Set([...readFileSync(join(root, file), "utf8").matchAll(pattern)].map((m) => m[1]));
  const read = names(CONFIG, /^ {2}(TANSU_[A-Z_]+): \{/gm);
  const listed = names(OPERATIONS, /^\| `(TANSU_[A-Z_]+)` \|/gm);
  if (read.size === 0) return [`${CONFIG}: no TANSU_* variable found: has the table of variables moved?`];
  return [
    ...[...read].filter((name) => !listed.has(name)).map((name) => `${OPERATIONS}: ${name} is not in the table`),
    ...[...listed].filter((name) => !read.has(name)).map((name) => `${OPERATIONS}: ${name} is not read by the server`),
  ];
}

export function checkDocs(root) {
  anchorCache.clear();
  const findings = variableProblems(root);
  for (const file of markdownFiles(root)) {
    const rel = relative(root, file);
    const agent = isAgentFile(rel);
    for (const { line, number } of proseLines(readFileSync(file, "utf8"))) {
      for (const target of linkTargets(line)) {
        const problem = checkLink(root, file, target);
        if (problem) findings.push(`${rel}:${number}: ${problem}`);
      }
      if (!agent) continue;
      for (const match of line.matchAll(/`([^`\n]+)`/g)) {
        const path = pathLike(match[1]);
        if (path && !existsSync(join(root, path)))
          findings.push(`${rel}:${number}: cited path does not exist: ${path}`);
      }
    }
  }
  return findings;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv[2] ?? join(dirname(new URL(import.meta.url).pathname), ".."));
  const findings = checkDocs(root);
  if (findings.length) {
    console.error(findings.join("\n"));
    console.error(`docs check: ${findings.length} problem(s)`);
    process.exit(1);
  }
  console.log(`docs check: ${markdownFiles(root).length} Markdown files, no dead references`);
}
