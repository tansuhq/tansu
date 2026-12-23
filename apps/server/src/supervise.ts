import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfigOrExit } from "./config.ts";
import { npmRunner, pendingChangeIn, safeModeIn } from "./plugin-tree.ts";
import { ensureDataDir, serveNpm, serverPermissions } from "./sandbox.ts";
import { superviseServer } from "./supervisor.ts";

// The container's entry point: the supervisor, with the server as its child
// under Node's permission model, and npm run here for it. Wiring only,
// exercised by the tests of what it calls and by the e2e smoke.
const config = loadConfigOrExit();
// From apps/server/dist/src/supervise.js, the repository root (/app in the image).
const appDir = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../..");
const pluginsDir = join(config.dataDir, "plugins");
const npm = npmRunner();
const log = (line: string) => console.error(line);
try {
  ensureDataDir(config.dataDir);
} catch (error) {
  log(`supervisor: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const supervisor = superviseServer({
  command: process.execPath,
  args: [
    ...serverPermissions(appDir, config.dataDir, config.backupCopyDir),
    fileURLToPath(new URL("./main.js", import.meta.url)),
  ],
  readyUrl: `http://127.0.0.1:${config.port}/ready`,
  pluginChange: pendingChangeIn(pluginsDir, npm),
  safeMode: safeModeIn(pluginsDir),
  onChild: (child) => serveNpm(child, { dir: pluginsDir, registry: config.npmRegistry, npm, log }),
  log,
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    void supervisor.stop(signal).then(() => process.exit(0));
  });
}
