// Rule 2, docs/architecture/rules-registry.md: merges happen only through
// GitHub auto-merge. The one exception is a Dependabot PR that is open, clean,
// not a major bump, and merged with its head SHA pinned. Any error while
// checking that exception blocks the merge.
import { execFileSync } from "node:child_process";
import { basename } from "../lib/shell.mjs";

const MERGE_PATH = /(?:^|\/)repos\/([^/\s]+)\/([^/\s]+)\/pulls\/(\d+)\/merge\/?(?:[?#].*)?$/;
const PR_URL = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/;

export function defaultGhApi(path) {
  return execFileSync("gh", ["api", path], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15000,
  });
}

export function originRepo(cwd) {
  try {
    const url = execFileSync("git", ["-C", cwd, "remote", "get-url", "origin"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
    const match = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url);
    return match ? { owner: match[1], repo: match[2] } : null;
  } catch {
    return null;
  }
}

// Returns null when the merge may go ahead, otherwise the reason to block.
export function dependabotException({ owner, repo, number, sha }, ghApi = defaultGhApi) {
  if (!owner || !repo || !number) return "the pull request could not be identified";
  if (!sha) return "direct merges are blocked; enable auto-merge instead (see docs/process.md)";
  let pr;
  try {
    pr = JSON.parse(ghApi(`repos/${owner}/${repo}/pulls/${number}`));
  } catch (error) {
    return `could not read PR #${number} (${String(error.message).split("\n")[0]}); failing closed`;
  }
  if (pr?.user?.login !== "dependabot[bot]") return `PR #${number} is not a Dependabot PR; enable auto-merge instead`;
  if (pr.state !== "open") return `PR #${number} is ${pr.state}`;
  if (pr.head?.sha !== sha) return `pinned SHA ${sha} is not the head of PR #${number}`;
  if (pr.mergeable_state !== "clean") return `PR #${number} is ${pr.mergeable_state}, not clean`;
  const bump = /from v?(\d+)\S* to v?(\d+)/.exec(pr.title ?? "");
  if (bump && bump[1] !== bump[2]) return `PR #${number} is a major bump; a human merges it`;
  return null;
}

function fieldValue(args, name) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (["-f", "-F", "--field", "--raw-field"].includes(arg) && args[i + 1]?.startsWith(`${name}=`)) {
      return args[i + 1].slice(name.length + 1);
    }
    for (const prefix of ["-f", "-F", "--field=", "--raw-field="]) {
      if (arg.startsWith(`${prefix}${name}=`)) return arg.slice(prefix.length + name.length + 1);
    }
  }
  return null;
}

function optionValue(args, names) {
  for (let i = 0; i < args.length; i++) {
    for (const name of names) {
      if (args[i] === name) return args[i + 1] ?? null;
      if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
    }
  }
  return null;
}

function fillPlaceholders(value, cwd) {
  if (!/\{owner\}|\{repo\}/.test(value)) return value;
  const origin = originRepo(cwd);
  if (!origin) return value;
  return value.replaceAll("{owner}", origin.owner).replaceAll("{repo}", origin.repo);
}

export function checkMerge(words, { cwd, ghApi = defaultGhApi }) {
  const reasons = [];
  if (words.some((word) => word.includes("mergePullRequest"))) {
    reasons.push("the GraphQL mergePullRequest mutation is blocked; enable auto-merge instead");
  }
  // gh pr merge
  for (let i = 0; i < words.length - 2; i++) {
    if (basename(words[i]) !== "gh" || words[i + 1] !== "pr" || words[i + 2] !== "merge") continue;
    const args = words.slice(i + 3);
    if (args.some((arg) => arg === "--auto" || arg === "--disable-auto")) continue;
    const target = args.find((arg) => !arg.startsWith("-") && (/^\d+$/.test(arg) || PR_URL.test(arg)));
    let owner = null;
    let repo = null;
    let number = null;
    const url = target ? PR_URL.exec(target) : null;
    if (url) [, owner, repo, number] = url;
    else if (target) {
      number = target;
      const flag = optionValue(args, ["-R", "--repo"]);
      const origin = flag ? { owner: flag.split("/")[0], repo: flag.split("/")[1] } : originRepo(cwd);
      owner = origin?.owner ?? null;
      repo = origin?.repo ?? null;
    }
    const sha = optionValue(args, ["--match-head-commit"]);
    const reason = dependabotException({ owner, repo, number, sha }, ghApi);
    if (reason) reasons.push(`gh pr merge: ${reason}`);
  }
  // REST: any word that names a pulls/<n>/merge endpoint (gh api, curl, ...)
  for (const word of words) {
    const match = MERGE_PATH.exec(fillPlaceholders(word, cwd));
    if (!match) continue;
    const [, owner, repo, number] = match;
    const isGhApi = words.some((w, k) => basename(w) === "gh" && words[k + 1] === "api");
    const sha = isGhApi ? fieldValue(words, "sha") : null;
    const reason = dependabotException({ owner, repo, number, sha }, ghApi);
    if (reason) reasons.push(`${word}: ${reason}`);
  }
  return reasons;
}

const AUTO_MERGE = /auto[_-]?merge/i;

export function checkMcpMerge(toolName, input, { ghApi = defaultGhApi } = {}) {
  if (!/merge/i.test(toolName) || AUTO_MERGE.test(toolName)) return [];
  const number = input.pullNumber ?? input.pull_number ?? input.number ?? null;
  const sha = input.sha ?? input.expected_head_sha ?? null;
  const reason = dependabotException({ owner: input.owner, repo: input.repo, number, sha }, ghApi);
  return reason ? [`${toolName}: ${reason}`] : [];
}
