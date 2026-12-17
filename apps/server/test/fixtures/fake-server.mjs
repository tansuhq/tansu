// A stand-in for the server process, driven by environment variables, for
// the supervisor's tests. It appends one line per event to FAKE_LOG.
import { appendFileSync, readFileSync } from "node:fs";
import { createServer } from "node:http";

const { FAKE_MODE, FAKE_LOG, FAKE_PORT } = process.env;
const record = (line) => appendFileSync(FAKE_LOG, `${line}\n`);
const launches = () =>
  readFileSync(FAKE_LOG, "utf8")
    .split("\n")
    .filter((l) => l === "start").length;

const safe = process.env.TANSU_SAFE_MODE === "1";
record(safe ? "start safe" : "start");

const rolledBack = () => readFileSync(FAKE_LOG, "utf8").split("\n").includes("rollback");

if (FAKE_MODE === "crash" || (FAKE_MODE === "crash-twice" && launches() <= 2)) {
  process.exit(1);
}
if (FAKE_MODE === "crash-until-rollback" && !rolledBack()) process.exit(1);
// Fails every normal boot, after some output, until the safe-mode launch left.
if (FAKE_MODE?.startsWith("safe-mode") && !safe && !readFileSync(FAKE_LOG, "utf8").split("\n").includes("left")) {
  process.stdout.write("server: listening\n");
  process.stderr.write(`${JSON.stringify({ level: "error", message: "setup failed", amount: 4250 })}\n`);
  process.stderr.write(`server: boot failed: ${"x".repeat(1200)}\n`);
  process.exit(1);
}
// Many lines per failed boot, in chunks that split lines.
if (FAKE_MODE === "chatty" && !safe) {
  const text = Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
  process.stderr.write(text.slice(0, 7));
  process.stderr.write(`${text.slice(7)}\n`, () => process.exit(1));
  // Never reaches /ready: it exits once the output is written.
  await new Promise(() => {});
}
// In safe mode, the admin's fix asks for a normal restart.
if (FAKE_MODE === "safe-mode-leave" && safe)
  setTimeout(() => {
    record("left");
    process.exit(75);
  }, 300);
// The server's own request for a restart, as after a plugin install.
if (FAKE_MODE === "restart-once" && launches() === 1) process.exit(75);

const ready = FAKE_MODE !== "never-ready";
const server = createServer((req, res) => {
  res.statusCode = req.url === "/ready" && ready ? 200 : 503;
  res.end();
});
server.listen(Number(FAKE_PORT), "127.0.0.1");

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    record(signal);
    if (FAKE_MODE === "ignore-term") return;
    server.close();
    process.exit(0);
  });
}
