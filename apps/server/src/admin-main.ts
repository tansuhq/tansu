import { runAdmin } from "./admin.ts";
import { loadConfigOrExit } from "./config.ts";

// The admin command's process: wiring only, exercised by the tests of runAdmin.
const config = loadConfigOrExit();
runAdmin(process.argv.slice(2), {
  dataDir: config.dataDir,
  io: { out: (line) => console.log(line), err: (line) => console.error(line) },
}).then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(`admin: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  },
);
