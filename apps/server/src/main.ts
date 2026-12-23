import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { variableStates } from "@tansuhq/core";
import { type Booted, boot } from "./boot.ts";
import { loadConfigOrExit } from "./config.ts";
import { npmRunner } from "./plugin-tree.ts";
import { readVerified, useEnvironmentProxy } from "./registry-access.ts";
import { brokeredNpm } from "./sandbox.ts";
import { createShutdown } from "./shutdown.ts";
import { RESTART_EXIT_CODE } from "./supervisor.ts";

// The server process: wiring only, exercised by the tests of what it calls.
// From apps/server/dist/src/main.js, the shell's build is apps/web/dist.
const webRoot = fileURLToPath(new URL("../../../web/dist", import.meta.url));
// The standard plugins sit at the repository root, as in the image.
const standardPluginsDir = fileURLToPath(new URL("../../../../plugins", import.meta.url));
// verified.json sits at the repository root, as in the image.
const verifiedFile = fileURLToPath(new URL("../../../../verified.json", import.meta.url));
const config = loadConfigOrExit();
// The registry, for the catalog and installs, may sit behind HTTPS_PROXY.
useEnvironmentProxy();

let http: ReturnType<typeof serve> | undefined;
let booted: Booted | undefined;
const shutdown = createShutdown({
  steps: [
    // An idle connection closes at once; an answer under way is finished.
    () => new Promise((resolve) => (http ? http.close(resolve) : resolve(undefined))),
    () => booted?.close(),
  ],
  exit: (code) => process.exit(code),
  log: (line) => console.error(line),
});
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => void shutdown(0));

boot({
  dataDir: config.dataDir,
  webRoot,
  publicUrl: config.publicUrl,
  trustedHeader: config.trustedHeader,
  trustedProxies: config.trustedProxies,
  setupCode: config.setupCode,
  logLevel: config.logLevel,
  standardPluginsDir,
  npmRegistry: config.npmRegistry,
  updateCheck: config.updateCheck,
  verified: readVerified(verifiedFile, (line) => console.error(line)),
  backupCopyDir: config.backupCopyDir,
  safeMode: config.safeMode,
  variables: variableStates(process.env),
  // Under the supervisor, npm runs there: this process may not start one.
  npm: process.send ? brokeredNpm() : npmRunner(),
  // The 202 is on its way; the supervisor starts the server again at once.
  restart: () => setTimeout(() => void shutdown(RESTART_EXIT_CODE), 250),
  listen: (app) => {
    http = serve({ fetch: app.fetch, port: config.port }, ({ port }) =>
      console.error(`server: listening on port ${port}`),
    );
  },
}).then(
  (server) => {
    booted = server;
    console.error("server: ready");
  },
  (error: unknown) => {
    console.error(`server: boot failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  },
);
