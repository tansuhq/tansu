import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfigOrExit } from "./config.ts";
import { npmRunner, pendingChangeIn, safeModeIn } from "./plugin-tree.ts";
import { superviseServer } from "./supervisor.ts";

// The container's entry point: the supervisor, with the server as its child.
// Wiring only, exercised by the tests of what it calls.
const config = loadConfigOrExit();
const supervisor = superviseServer({
  command: process.execPath,
  args: [fileURLToPath(new URL("./main.js", import.meta.url))],
  readyUrl: `http://127.0.0.1:${config.port}/ready`,
  pluginChange: pendingChangeIn(join(config.dataDir, "plugins"), npmRunner()),
  safeMode: safeModeIn(join(config.dataDir, "plugins")),
  log: (line) => console.error(line),
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    void supervisor.stop(signal).then(() => process.exit(0));
  });
}
