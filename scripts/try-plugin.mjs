#!/usr/bin/env node
// A plugin in a running Tansu, without publishing it: installs the plugin's
// `npm pack` tarball in a scratch instance and starts this clone's server on
// it. Run `npm run build` here and in the plugin first. The scratch instance
// is set up with invented settings and an admin whose password is printed;
// --fresh starts it over, which a changed migration needs.
// It skips the installer's own checks but runs `tansu plugin validate`.
// --language it sets a new instance up in Italian; the language is chosen at
// setup and stays, so one that exists needs --fresh as well.
// --demo fills the standard plugins with an invented household, so that a
// plugin that reads their contracts has something to read.
// --check starts a throwaway instance and stops once the plugin runs: the
// exit code says whether it does.
// Usage: npm run try-plugin -- <plugin-dir> [--fresh] [--language en|it] [--port <port>] [--demo] [--check]
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { PLUGIN_EXPORTS } from "./demo-data/plugin-exports.mjs";

/** The package.json of `<data>/plugins` that installs `tarball`, with the plugin's own overrides made absolute. */
export function instancePackage(plugin, pluginDir, tarball) {
  const absolute = (spec) => (spec.startsWith("file:") ? `file:${resolve(pluginDir, spec.slice(5))}` : spec);
  const overrides = Object.fromEntries(
    Object.entries(plugin.overrides ?? {}).map(([name, spec]) => [
      name,
      typeof spec === "string" ? absolute(spec) : spec,
    ]),
  );
  return { private: true, dependencies: { [plugin.name]: `file:${tarball}` }, overrides };
}

const PASSWORD_FILE = "try-plugin-password";
const NUMBER_LOCALES = { en: "en-GB", it: "it-IT" };

/** Where the scratch instance of the plugin with this id lives. */
export const scratchDir = (id) => join(tmpdir(), `tansu-try-${id}`);

function install(pluginDir, data) {
  const plugins = join(data, "plugins");
  // Everything npm made goes, the lockfile too: the tarball has the same name and version each time.
  rmSync(plugins, { recursive: true, force: true });
  mkdirSync(plugins, { recursive: true });
  const pack = (args) => execFileSync("npm", ["pack", "--silent", "--ignore-scripts", ...args], { cwd: pluginDir });
  pack(["--pack-destination", plugins]);
  const tarball = join(
    plugins,
    readdirSync(plugins).find((name) => name.endsWith(".tgz")),
  );
  const plugin = JSON.parse(readFileSync(join(pluginDir, "package.json"), "utf8"));
  writeFileSync(join(plugins, "package.json"), JSON.stringify(instancePackage(plugin, pluginDir, tarball), null, 2));
  execFileSync("npm", ["install", "--prefix", plugins, "--ignore-scripts", "--no-audit", "--no-fund"], {
    stdio: ["ignore", "ignore", "inherit"],
  });
}

const answers = (url) =>
  fetch(`${url}/ready`).then(
    () => true,
    () => false,
  );

async function ready(url, server) {
  for (let i = 0; i < 200 && server.exitCode === null; i++) {
    if (
      await fetch(`${url}/ready`).then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
    await new Promise((done) => setTimeout(done, 150));
  }
  throw new Error("the server did not become ready; its log above says why");
}

const json = (url, body, cookie) => ({
  method: "POST",
  headers: { "content-type": "application/json", origin: url, ...(cookie ? { cookie } : {}) },
  body: JSON.stringify(body),
});

/** The session cookie of the scratch admin, whose instance is set up on the first run. */
async function signIn(url, passwordFile, language) {
  const fresh = !existsSync(passwordFile);
  if (fresh) writeFileSync(passwordFile, randomBytes(12).toString("hex"), { mode: 0o600 });
  const password = readFileSync(passwordFile, "utf8");
  const numberLocale = NUMBER_LOCALES[language ?? "en"];
  const instance = { baseCurrency: "EUR", language: language ?? "en", numberLocale, timeZone: "Europe/Rome" };
  const answer = fresh
    ? await fetch(`${url}/api/_tansu/setup`, json(url, { username: "admin", password, ...instance }))
    : await fetch(`${url}/api/_tansu/login`, json(url, { username: "admin", password }));
  if (!answer.ok) throw new Error(`sign-in answered ${answer.status}: ${await answer.text()}`);
  return {
    password,
    cookie: answer.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; "),
  };
}

/** Imports the synthetic household, as an admin uploads a plugin's export; a second time changes nothing. */
async function importDemo(root, url, cookie) {
  for (const plugin of Object.keys(PLUGIN_EXPORTS)) {
    const file = execFileSync(process.execPath, [join(root, "scripts/demo-data/cli.mjs"), "--plugin", plugin], {
      maxBuffer: 64 * 1024 * 1024,
    });
    const answer = await fetch(`${url}/api/_tansu/import`, json(url, JSON.parse(file), cookie));
    if (!answer.ok) throw new Error(`the demo data of ${plugin} answered ${answer.status}: ${await answer.text()}`);
  }
}

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      fresh: { type: "boolean" },
      check: { type: "boolean" },
      demo: { type: "boolean" },
      language: { type: "string" },
      port: { type: "string", default: "7171" },
    },
  });
  if (positionals.length !== 1)
    throw new Error(
      "usage: npm run try-plugin -- <plugin-dir> [--fresh] [--language en|it] [--port <port>] [--demo] [--check]",
    );
  if (values.language !== undefined && !Object.hasOwn(NUMBER_LOCALES, values.language))
    throw new Error(`--language is one of ${Object.keys(NUMBER_LOCALES).join(", ")}`);
  const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
  const pluginDir = resolve(process.env.INIT_CWD ?? process.cwd(), positionals[0]);
  const supervisor = join(root, "apps/server/dist/src/supervise.js");
  if (!existsSync(supervisor)) throw new Error("run `npm ci --ignore-scripts` and `npm run build` in this clone first");
  const validate = join(root, "packages/cli/dist/src/bin.js");
  if (spawnSync(process.execPath, [validate, "plugin", "validate", pluginDir], { stdio: "inherit" }).status !== 0)
    throw new Error("the plugin is not valid (has it been built?)");

  const url = `http://localhost:${values.port}`;
  if (await answers(url)) throw new Error(`something already answers at ${url}; stop it or pass --port`);

  const { id } = JSON.parse(readFileSync(join(pluginDir, "package.json"), "utf8")).tansu;
  const data = values.check ? mkdtempSync(join(tmpdir(), "tansu-check-")) : scratchDir(id);
  if (values.fresh) rmSync(data, { recursive: true, force: true });
  if (values.language && existsSync(join(data, PASSWORD_FILE)))
    throw new Error("this scratch instance already has a language; add --fresh to start it over in another");
  install(pluginDir, data);

  const env = { ...process.env, TANSU_PORT: values.port, TANSU_DATA_DIR: data, TANSU_UPDATE_CHECK: "false" };
  const server = spawn(process.execPath, [supervisor], { env, stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.kill(signal));
  let failed = false;
  server.on("exit", (code) => {
    if (values.check) rmSync(data, { recursive: true, force: true });
    process.exit(failed ? 1 : (code ?? 1));
  });
  try {
    await ready(url, server);
    const { password, cookie } = await signIn(url, join(data, PASSWORD_FILE), values.language);
    const listed = await (await fetch(`${url}/api/_tansu/plugins`, { headers: { cookie } })).json();
    const mine = listed.plugins.find((plugin) => plugin.pluginId === id);
    if (mine?.state !== "ready") throw new Error(`${id} is not running: ${mine?.reason ?? "not found"}`);
    if (values.demo) await importDemo(root, url, cookie);
    console.log(`\n${id} is running at ${url} (data in ${basename(data)} under ${dirname(data)})`);
    if (values.check) return server.kill();
    console.log(`Sign in as admin with the password ${password}. Ctrl+C stops it.`);
  } catch (error) {
    failed = true;
    server.kill();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch((error) => {
    console.error(`try-plugin: ${error.message}`);
    process.exitCode = 1;
  });
