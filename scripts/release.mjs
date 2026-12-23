#!/usr/bin/env node
// The steps of a release (docs/releasing.md), run by .github/workflows/release.yml
// and nothing else. Each one can run again after a failure: what is already
// published is left as it is.
//   plan [tag]                         what the tag releases; without a tag, a dry run
//   pack <folder>                      packs the built npm packages into <folder>
//   npm <folder> <npm tag> [--dry-run] publishes the packed packages in <folder>
//   image <repository> <version>       pushes tansu:release-amd64 and -arm64 as one image
//   image-tags <repository> <version> [tag...]  moves the tags to that image
//   manifest <version> <folder>        writes the versions.json the update check reads
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { publicPackages } from "./check-packages.mjs";
import { currentVersion } from "./set-version.mjs";

const PLACEHOLDER = "0.0.0";
export const ARCHITECTURES = ["amd64", "arm64"];
const RELEASES = "https://github.com/tansuhq/tansu/releases/tag";

/** major, minor and patch as numbers, and whether the version is a pre-release. */
function parse(version) {
  const [core, ...rest] = version.split("-");
  const [major, minor, patch] = core.split(".").map(Number);
  return { major, minor, patch, prerelease: rest.length > 0 };
}
const order = (a, b) => a.major - b.major || a.minor - b.minor || a.patch - b.patch;

/**
 * What a release of `version` publishes, given every tag in the repository.
 * A pre-release gets its own number and `next` on npm, and moves no image
 * tag. A stable one moves `1.2`, `1` and `latest`, each only when no newer
 * release has it: a fix to an old line must not take `latest` back.
 */
export function releasePlan(version, tags) {
  const own = parse(version);
  if (own.prerelease) return { version, prerelease: true, latest: false, npmTag: "next", imageTags: [] };
  const others = tags
    .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag) && tag !== `v${version}`)
    .map((tag) => parse(tag.slice(1)));
  const newest = (among) => others.filter(among).every((other) => order(own, other) > 0);
  const latest = newest(() => true);
  const line = `${own.major}.${own.minor}`;
  return {
    version,
    prerelease: false,
    latest,
    // npm refuses a tag that reads as a version range, such as `v1.2`.
    npmTag: latest ? "latest" : `release-${line}`,
    imageTags: [
      ...(newest((o) => o.major === own.major && o.minor === own.minor) ? [line] : []),
      ...(newest((o) => o.major === own.major) ? [String(own.major)] : []),
      ...(latest ? ["latest"] : []),
    ],
  };
}

/** Why `tag` cannot be released, or nothing. */
export function tagProblems(tag, version, onMain) {
  const problems = [];
  if (tag !== `v${version}`) problems.push(`the tag is ${tag} and the packages are at ${version}`);
  if (version === PLACEHOLDER) problems.push(`${PLACEHOLDER} is the version before the first release`);
  if (!onMain) problems.push(`${tag} is not on main`);
  return problems;
}

/** Packages in the order to publish them: each after those it depends on. */
export function publishOrder(manifests) {
  const byName = new Map(manifests.map((manifest) => [manifest.name, manifest]));
  const ordered = new Set();
  const visit = (manifest, path) => {
    if (ordered.has(manifest)) return;
    if (path.includes(manifest.name)) throw new Error(`packages depend on each other: ${path.join(", ")}`);
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })) {
      const needed = byName.get(name);
      if (needed) visit(needed, [...path, manifest.name]);
    }
    ordered.add(manifest);
  };
  for (const manifest of manifests) visit(manifest, []);
  return [...ordered];
}

/** The file name `npm pack` gives a package. */
export const tarballOf = ({ name, version }) => `${name.replace("@", "").replace("/", "-")}-${version}.tgz`;

/** The version manifest that every instance compares itself with (ADR 0015). */
export const versionManifest = (version) => ({ latest: version, notes: `${RELEASES}/v${version}` });

const run = (command, ...args) => execFileSync(command, args, { stdio: ["ignore", "inherit", "inherit"] });
const output = (command, ...args) =>
  execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const attempt = (...command) => {
  try {
    return output(...command);
  } catch {
    return null;
  }
};

/** Prints the values, and hands them to the workflow's next steps. */
function report(values) {
  const lines = Object.entries(values).map(([name, value]) => `${name}=${value}`);
  console.log(lines.join("\n"));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
}

function plan(root, tag) {
  const version = currentVersion(root);
  if (tag) {
    const onMain = attempt("git", "merge-base", "--is-ancestor", "HEAD", "origin/main") !== null;
    const problems = tagProblems(tag, version, onMain);
    if (problems.length) throw new Error(problems.join("\n"));
  }
  const { imageTags, npmTag, ...rest } = releasePlan(version, output("git", "tag", "--list").split("\n"));
  report({ publish: Boolean(tag), ...rest, "npm-tag": npmTag, "image-tags": imageTags.join(" ") });
}

function packPackages(root, folder) {
  mkdirSync(folder, { recursive: true });
  for (const path of publicPackages(root))
    execFileSync("npm", ["pack", "--ignore-scripts", "--silent", "--pack-destination", resolve(folder)], {
      cwd: join(root, path),
      stdio: ["ignore", "inherit", "inherit"],
    });
}

function publishPackages(root, folder, npmTag, dryRun) {
  const manifests = publicPackages(root).map((path) => JSON.parse(readFileSync(join(root, path, "package.json"))));
  for (const manifest of publishOrder(manifests)) {
    const spec = `${manifest.name}@${manifest.version}`;
    if (attempt("npm", "view", spec, "version")) {
      console.log(`${spec} is published already`);
      continue;
    }
    const file = resolve(folder, tarballOf(manifest));
    const extra = dryRun ? ["--dry-run"] : [];
    run("npm", "publish", file, "--access", "public", "--tag", npmTag, "--ignore-scripts", ...extra);
  }
}

/** The digest of a published image, or null when there is none. */
const digestOf = (reference) =>
  attempt("docker", "buildx", "imagetools", "inspect", reference, "--format", "{{.Manifest.Digest}}");

function publishedDigest(reference) {
  const digest = digestOf(reference);
  if (!digest) throw new Error(`${reference} is not in the registry`);
  return digest;
}

function pushImage(repository, version) {
  const target = `${repository}:${version}`;
  if (digestOf(target)) console.log(`${target} is published already`);
  else {
    const parts = ARCHITECTURES.map((arch) => {
      const local = `tansu:release-${arch}`;
      const found = output("docker", "image", "inspect", "--format", "{{.Architecture}}", local);
      if (found !== arch) throw new Error(`${local} is built for ${found}`);
      run("docker", "tag", local, `${target}-${arch}`);
      run("docker", "push", "--quiet", `${target}-${arch}`);
      return `${target}-${arch}`;
    });
    run("docker", "buildx", "imagetools", "create", "--tag", target, ...parts);
  }
  report({ digest: publishedDigest(target) });
}

function moveTags(repository, version, tags) {
  const source = `${repository}@${publishedDigest(`${repository}:${version}`)}`;
  if (tags.length === 0) return console.log("no tag moves");
  run("docker", "buildx", "imagetools", "create", ...tags.flatMap((tag) => ["--tag", `${repository}:${tag}`]), source);
}

function writeManifest(version, folder) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "versions.json"), `${JSON.stringify(versionManifest(version), null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
  const [step, ...args] = process.argv.slice(2);
  const steps = {
    plan: () => plan(root, args[0]),
    pack: () => packPackages(root, args[0]),
    npm: () => publishPackages(root, args[0], args[1], args[2] === "--dry-run"),
    image: () => pushImage(args[0], args[1]),
    "image-tags": () => moveTags(args[0], args[1], args.slice(2)),
    manifest: () => writeManifest(args[0], args[1]),
  };
  if (!Object.hasOwn(steps, step ?? "")) {
    console.error(`usage: node scripts/release.mjs ${Object.keys(steps).join(" | ")}`);
    process.exit(2);
  }
  try {
    steps[step]();
  } catch (error) {
    console.error(`release: ${error.message}`);
    process.exit(1);
  }
}
