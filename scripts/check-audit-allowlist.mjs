#!/usr/bin/env node
// Rule 22 (docs/architecture/rules-registry.md): every advisory the
// dependency audit allowlists in audit-ci.json names, in its `notes`, an
// accepted risk (`AR-<n>`) in docs/architecture/accepted-risks.md, and that
// entry has a trigger. A bare string entry names no risk, so it is refused.
// The audit itself needs the network and runs in .github/workflows/audit.yml.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const RISK = /\bAR-(\d+)\b/;

/** `AR-<n>` → whether its section in accepted-risks.md has a non-empty trigger. */
export function acceptedRisks(markdown) {
  const risks = new Map();
  let current = null;
  for (const line of markdown.split("\n")) {
    const heading = /^##\s+AR-(\d+)\./.exec(line);
    if (heading) {
      current = `AR-${heading[1]}`;
      risks.set(current, false);
    } else if (/^##\s/.test(line)) {
      current = null;
    } else if (current && /^-\s+\*\*Trigger\.\*\*\s+\S/.test(line)) {
      risks.set(current, true);
    }
  }
  return risks;
}

/** What is wrong with the allowlist of `config` (audit-ci.json, parsed) against `risksMarkdown`. */
export function allowlistProblems(config, risksMarkdown) {
  const risks = acceptedRisks(risksMarkdown);
  const allowlist = config.allowlist ?? [];
  if (!Array.isArray(allowlist)) return ["audit-ci.json: allowlist is not a list"];
  const problems = [];
  for (const entry of allowlist) {
    if (typeof entry === "string") {
      problems.push(`audit-ci.json: ${entry}: names no accepted risk; write { "${entry}": { "notes": "AR-<n>: …" } }`);
      continue;
    }
    for (const [id, record] of Object.entries(entry ?? {})) {
      const risk = RISK.exec(record?.notes ?? "")?.[0];
      if (!risk) problems.push(`audit-ci.json: ${id}: its notes name no accepted risk (AR-<n>)`);
      else if (!risks.has(risk)) problems.push(`audit-ci.json: ${id}: ${risk} is not in accepted-risks.md`);
      else if (!risks.get(risk)) problems.push(`audit-ci.json: ${id}: ${risk} has no trigger in accepted-risks.md`);
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv[2] ?? join(new URL(".", import.meta.url).pathname, ".."));
  const config = JSON.parse(readFileSync(join(root, "audit-ci.json"), "utf8"));
  const problems = allowlistProblems(
    config,
    readFileSync(join(root, "docs", "architecture", "accepted-risks.md"), "utf8"),
  );
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  const count = (config.allowlist ?? []).length;
  console.log(
    `audit allowlist: ${count} ${count === 1 ? "entry" : "entries"}, each with an accepted risk and a trigger`,
  );
}
