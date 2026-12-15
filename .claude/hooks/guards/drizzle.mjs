// Rule 3, docs/architecture/rules-registry.md: migrations are hand-written SQL.
// `drizzle-kit generate` is blocked, directly or through a package script.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { basename } from "../lib/shell.mjs";

function generates(text) {
  return /drizzle-kit(@\S*)?\s+(\S+\s+)*generate\b/.test(text);
}

function packageScripts(root, depth = 2) {
  const scripts = [];
  const visit = (dir, level) => {
    const file = join(dir, "package.json");
    if (existsSync(file)) {
      try {
        const json = JSON.parse(readFileSync(file, "utf8"));
        for (const [name, body] of Object.entries(json.scripts ?? {})) scripts.push({ file, name, body: String(body) });
      } catch {
        // an unreadable package.json can't hide a script from npm either
      }
    }
    if (level >= depth) return;
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") {
        visit(join(dir, entry.name), level + 1);
      }
    }
  };
  visit(root, 0);
  return scripts;
}

const RUNNER_OPTIONS_WITH_VALUE = new Set(["-w", "--workspace", "--prefix", "-C", "--filter", "--cwd"]);

function scriptName(words, start) {
  for (let i = start; i < words.length; i++) {
    const word = words[i];
    if (word.startsWith("-")) {
      if (RUNNER_OPTIONS_WITH_VALUE.has(word)) i++;
      continue;
    }
    return word;
  }
  return null;
}

export function checkDrizzle(words, { cwd, root = cwd }) {
  const reasons = [];
  const kit = words.findIndex((word) => basename(word).replace(/@.*$/, "") === "drizzle-kit");
  if (kit !== -1 && words.slice(kit + 1).includes("generate")) {
    reasons.push("drizzle-kit generate is blocked: write the migration SQL by hand (docs/process.md)");
  }
  for (let i = 0; i < words.length; i++) {
    const runner = basename(words[i]);
    if (!["npm", "pnpm", "yarn", "bun"].includes(runner)) continue;
    const next = words[i + 1];
    const start = next === "run" || next === "run-script" ? i + 2 : runner === "npm" ? -1 : i + 1;
    if (start === -1) continue;
    const name = scriptName(words, start);
    if (!name) continue;
    const hits = [...packageScripts(cwd), ...(root !== cwd ? packageScripts(root) : [])].filter(
      (script) => script.name === name && generates(script.body),
    );
    if (hits.length) reasons.push(`script "${name}" runs drizzle-kit generate (${hits[0].file})`);
  }
  return reasons;
}
