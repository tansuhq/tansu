import { fileURLToPath } from "node:url";
import { runAdmin, runDiagnostics } from "./admin.ts";
import { loadConfigOrExit } from "./config.ts";

// The admin command's process: wiring only, exercised by the tests of
// runAdmin and runDiagnostics.
const io = { out: (line: string) => console.log(line), err: (line: string) => console.error(line) };
const args = process.argv.slice(2);
const run =
  args.length === 1 && args[0] === "diagnostics"
    ? // The standard plugins sit at the repository root, as in the image.
      runDiagnostics(process.env, {
        io,
        standardPluginsDir: fileURLToPath(new URL("../../../../plugins", import.meta.url)),
      })
    : runAdmin(args, { dataDir: loadConfigOrExit().dataDir, io });
run.then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(`admin: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  },
);
