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

record("start");

const rolledBack = () => readFileSync(FAKE_LOG, "utf8").split("\n").includes("rollback");

if (FAKE_MODE === "crash" || (FAKE_MODE === "crash-twice" && launches() <= 2)) {
  process.exit(1);
}
if (FAKE_MODE === "crash-until-rollback" && !rolledBack()) process.exit(1);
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
