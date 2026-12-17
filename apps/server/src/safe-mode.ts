import { type ApiEnv, redact, requireRole } from "@tansuhq/core";
import type { Hono } from "hono";
import { SAFE_MODE_LINE_LENGTH, SAFE_MODE_LOG_LINES, type SafeModeRecord } from "./plugin-tree.ts";

// Safe mode (M2-09, ADR 0022): when the boot after a plugin rollback fails
// too, the supervisor writes what it knows to <data>/plugins/.safe-mode.json
// and starts the server with TANSU_SAFE_MODE=1 (the file lives with the
// marker in plugin-tree.ts, so the supervisor never loads the core). The
// server then loads the core and the standard plugins only, and shows the
// admin the record through GET /api/_tansu/safe-mode.

/**
 * One output line as the browser may see it (rule 29): a JSON log line goes
 * through the logger's redaction again, any line is cut to
 * SAFE_MODE_LINE_LENGTH characters.
 */
export function redactLogLine(line: string): string {
  let shown = line;
  if (line.trimStart().startsWith("{")) {
    try {
      shown = JSON.stringify(redact(JSON.parse(line)));
    } catch {
      // Not JSON after all: a plain line, kept as it is.
    }
  }
  return shown.length > SAFE_MODE_LINE_LENGTH ? `${shown.slice(0, SAFE_MODE_LINE_LENGTH)}…` : shown;
}

/** What GET /api/_tansu/safe-mode answers. */
export type SafeModeStatus =
  | { active: false }
  | {
      active: true;
      /** The plugin change the server could not boot with; null when an admin forced safe mode. */
      change: { package: string; version: string; action: "install" | "uninstall"; at: string } | null;
      log: string[];
    };

export function safeModeStatus(active: boolean, record: SafeModeRecord | null): SafeModeStatus {
  if (!active) return { active: false };
  if (!record) return { active: true, change: null, log: [] };
  const { log, ...change } = record;
  return { active: true, change, log: log.slice(-SAFE_MODE_LOG_LINES).map(redactLogLine) };
}

/** GET /_tansu/safe-mode, admin only: whether this process runs in safe mode, and why. */
export function safeModeRoutes(api: Hono<ApiEnv>, status: SafeModeStatus): void {
  api.get("/_tansu/safe-mode", requireRole("admin"), (c) => c.json(status));
}
