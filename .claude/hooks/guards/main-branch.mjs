// Rule 1, docs/architecture/rules-registry.md: never commit or push to main.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { gitInvocations } from "../lib/shell.mjs";

export const PROTECTED_BRANCH = "main";

export function currentBranch(dir) {
  try {
    return execFileSync("git", ["-C", dir, "symbolic-ref", "--short", "-q", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
  } catch {
    return null; // not a repository, or a detached HEAD
  }
}

// git push options that take their value as the next word.
const PUSH_OPTIONS_WITH_VALUE = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);

function pushReason(args, branch) {
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (arg === "--all" || arg === "--mirror" || arg === "--branches") {
      return `git push ${arg} would push ${PROTECTED_BRANCH} too`;
    }
    if (arg.startsWith("-")) {
      if (PUSH_OPTIONS_WITH_VALUE.has(arg)) i++;
      continue;
    }
    positional.push(arg);
  }
  const refspecs = positional.slice(1);
  if (refspecs.length === 0) {
    return branch() === PROTECTED_BRANCH
      ? `git push with no refspec pushes the current branch, ${PROTECTED_BRANCH}`
      : null;
  }
  for (const spec of refspecs) {
    const plain = spec.replace(/^\+/, "");
    const colon = plain.lastIndexOf(":");
    const destination = (colon === -1 ? plain : plain.slice(colon + 1)).replace(/^refs\/heads\//, "");
    if (destination === PROTECTED_BRANCH) return `refspec ${spec} targets ${PROTECTED_BRANCH}`;
    if (colon === -1 && (destination === "HEAD" || destination === "@") && branch() === PROTECTED_BRANCH) {
      return `refspec ${spec} is the current branch, ${PROTECTED_BRANCH}`;
    }
  }
  return null;
}

export function checkMainBranch(words, { cwd }) {
  const reasons = [];
  for (const { dir, sub, args } of gitInvocations(words)) {
    const where = dir ? resolve(cwd, dir) : cwd;
    let cached;
    const branch = () => {
      if (cached === undefined) cached = currentBranch(where);
      return cached;
    };
    if (sub === "commit" && branch() === PROTECTED_BRANCH) {
      reasons.push(`git commit on ${PROTECTED_BRANCH}: create a branch first`);
    }
    if (sub === "push") {
      const reason = pushReason(args, branch);
      if (reason) reasons.push(reason);
    }
  }
  return reasons;
}
