import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { boot } from "./boot.ts";
import { loadConfigOrExit } from "./config.ts";

// The server process: wiring only, exercised by the tests of what it calls.
// From apps/server/dist/src/main.js, the shell's build is apps/web/dist.
const webRoot = fileURLToPath(new URL("../../../web/dist", import.meta.url));
const config = loadConfigOrExit();

boot({
  dataDir: config.dataDir,
  webRoot,
  publicUrl: config.publicUrl,
  listen: (app) => {
    serve({ fetch: app.fetch, port: config.port }, ({ port }) => console.error(`server: listening on port ${port}`));
  },
}).then(
  () => console.error("server: ready"),
  (error: unknown) => {
    console.error(`server: boot failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  },
);
