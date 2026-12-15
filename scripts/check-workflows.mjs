#!/usr/bin/env node
// Workflow hygiene (rule 8, docs/architecture/rules-registry.md):
// - every `uses:` names a local action, or pins a full commit id (40 hex for
//   a SHA-1 repository, 64 for a SHA-256 one) followed by a `# vX` comment
//   (Dependabot updates both); a docker:// image pins a digest;
// - every workflow sets top-level `permissions:`.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function workflowProblems(name, text) {
  const problems = [];
  if (!/^permissions:/m.test(text)) problems.push(`${name}: no top-level permissions`);
  text.split("\n").forEach((line, index) => {
    const match = /^\s*(?:-\s*)?uses:\s*["']?([^\s"'#]+)["']?\s*(#.*)?$/.exec(line);
    if (!match) return;
    const [, ref, comment] = match;
    const where = `${name}:${index + 1}`;
    if (ref.startsWith("./")) return;
    if (ref.startsWith("docker://")) {
      if (!/@sha256:[0-9a-f]{64}$/.test(ref)) problems.push(`${where}: docker image not pinned by digest: ${ref}`);
      return;
    }
    if (!/^[\w.-]+\/[\w./-]+@(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(ref))
      problems.push(`${where}: action not pinned to a full commit SHA: ${ref}`);
    else if (!/^#\s*v\d/.test(comment ?? "")) problems.push(`${where}: pinned action has no "# vX" version comment`);
  });
  return problems;
}

export function checkWorkflows(root) {
  const dir = join(root, ".github", "workflows");
  return readdirSync(dir)
    .filter((file) => /\.ya?ml$/.test(file))
    .sort()
    .flatMap((file) => workflowProblems(`.github/workflows/${file}`, readFileSync(join(dir, file), "utf8")));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv[2] ?? join(new URL(".", import.meta.url).pathname, ".."));
  const problems = checkWorkflows(root);
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log("workflows: actions pinned, permissions set");
}
