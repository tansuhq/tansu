import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const HOOKS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

export function tempDir(prefix = "tansu-hooks-") {
  return mkdtempSync(join(tmpdir(), prefix));
}

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

export function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

// A repository with one commit on `branch` and an origin on GitHub.
export function repoOn(branch, origin = "https://github.com/acme/widgets.git") {
  const dir = tempDir("tansu-repo-");
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "# test\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "remote", "add", "origin", origin);
  if (branch !== "main") git(dir, "checkout", "-q", "-b", branch);
  return dir;
}

export function writeFile(root, rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
}

// A fake `gh` on PATH that prints $FAKE_GH_OUT, or fails when $FAKE_GH_FAIL is set.
export function fakeGhPath() {
  const bin = tempDir("tansu-fakegh-");
  const script = join(bin, "gh");
  writeFileSync(
    script,
    '#!/bin/sh\nif [ -n "$FAKE_GH_FAIL" ]; then echo "HTTP 502" >&2; exit 1; fi\nprintf "%s" "$FAKE_GH_OUT"\n',
  );
  chmodSync(script, 0o755);
  return bin;
}

export function runHook(script, input, env = {}) {
  const result = spawnSync(process.execPath, [join(HOOKS_DIR, script)], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return { code: result.status, stderr: result.stderr, stdout: result.stdout };
}

export function dependabotPr(overrides = {}) {
  return {
    user: { login: "dependabot[bot]" },
    state: "open",
    head: { sha: "abc123" },
    mergeable_state: "clean",
    title: "build(deps): bump the minor-and-patch group with 3 updates",
    ...overrides,
  };
}
