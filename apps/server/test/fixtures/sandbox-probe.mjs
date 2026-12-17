// Plugin-like code under the server's permission profile (issue 130): what
// it may and may not do. Run by sandbox.test.ts with the profile's flags and
// an IPC channel; prints one JSON line with what each attempt gave.
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { brokeredNpm } from "../../src/sandbox.ts";

const { PROBE_DATA, PROBE_APP } = process.env;
const attempt = async (run) => {
  try {
    await run();
    return "allowed";
  } catch (error) {
    return error.code ?? error.message;
  }
};

const out = {
  readOutside: await attempt(() => readFileSync("/etc/hostname")),
  writeApp: await attempt(() => writeFileSync(join(PROBE_APP, "probe-was-here"), "x")),
  writeData: await attempt(() => writeFileSync(join(PROBE_DATA, "probe.txt"), "x")),
  readData: await attempt(() => readFileSync(join(PROBE_DATA, "probe.txt"))),
  shell: await attempt(
    () =>
      new Promise((resolve, reject) => execFile("sh", ["-c", "cat /etc/hostname"], (e) => (e ? reject(e) : resolve()))),
  ),
  worker: await attempt(() => new Worker(new URL(import.meta.url))),
  addon: await attempt(() => process.dlopen({ exports: {} }, join(PROBE_DATA, "addon.node"))),
  npm: await attempt(() =>
    brokeredNpm()([
      "install",
      "--prefix",
      join(PROBE_DATA, "plugins"),
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--cache",
      join(PROBE_DATA, "plugins", ".npm-cache"),
      "--registry",
      "http://registry.invalid/",
      "--save-exact",
      "tansu-plugin-x@1.0.0",
    ]),
  ),
  npmScripts: await attempt(() => brokeredNpm()(["exec", "--", "sh"])),
};
process.stdout.write(`${JSON.stringify(out)}\n`);
process.disconnect();
