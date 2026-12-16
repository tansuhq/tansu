import type { Logger } from "@tansuhq/sdk";
import { LOG_LEVELS, type LogLevel } from "./config.ts";

// Structured logging (ADR 0015, rule 29 in docs/architecture/rules-registry.md):
// one JSON object per line, with time, level and message first. A field whose
// key names money, free text, a counterparty, an account or a credential is
// replaced with "[redacted]", whole subtree included, at any depth. Messages
// are not scanned: they are constants, and values go in fields.

export const REDACTED = "[redacted]";
const MAX_DEPTH = 8;
const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
const RESERVED = new Set(["time", "level", "message"]);

const SENSITIVE =
  /amount|balance|total|value|price|description|note|memo|merchant|payee|account|iban|password|passphrase|token|secret/i;

/** True for a field name that may carry an amount, personal text, a counterparty, an account or a credential. */
export const isSensitiveKey = (key: string): boolean => SENSITIVE.test(key);

/** A copy of `value` that JSON can hold and that carries no sensitive field. */
export function redact(value: unknown): unknown {
  const ancestors = new Set<object>();
  const walk = (current: unknown, depth: number): unknown => {
    if (typeof current === "bigint") return String(current);
    if (current instanceof Date) return Number.isNaN(current.getTime()) ? null : current.toISOString();
    if (typeof current !== "object" || current === null) return current;
    if (ancestors.has(current)) return "[circular]";
    if (depth >= MAX_DEPTH) return "[truncated]";
    // An error's message may quote the data that caused it: keep its name and code only.
    if (current instanceof Error) {
      const code = (current as { code?: unknown }).code;
      return typeof code === "string" ? { name: current.name, code } : { name: current.name };
    }
    ancestors.add(current);
    try {
      if (Array.isArray(current)) return current.map((item) => walk(item, depth + 1) ?? null);
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(current)) {
        if (item === undefined || typeof item === "function" || typeof item === "symbol") continue;
        out[key] = isSensitiveKey(key) ? REDACTED : walk(item, depth + 1);
      }
      return out;
    } finally {
      ancestors.delete(current);
    }
  };
  return walk(value, 0);
}

const isLevel = (level: unknown): level is LogLevel => (LOG_LEVELS as readonly unknown[]).includes(level);

function line(level: LogLevel, message: string, fields: Record<string, unknown>, now?: () => Date): string {
  const rest = Object.fromEntries(Object.entries(fields).filter(([key]) => !RESERVED.has(key)));
  return JSON.stringify({
    ...(now ? { time: now().toISOString() } : {}),
    level,
    message,
    ...(redact(rest) as Record<string, unknown>),
  });
}

export type StructuredLogger = Logger & { child(fields: Record<string, unknown>): StructuredLogger };

/**
 * A logger that writes JSON lines at or above `level`. Without `now` the
 * line has no time: a `logSink` downstream adds it.
 */
export function createLogger(options: {
  write: (line: string) => void;
  level?: LogLevel;
  now?: () => Date;
  fields?: Record<string, unknown>;
}): StructuredLogger {
  const minimum = RANK[options.level ?? "info"];
  const base = options.fields ?? {};
  const at =
    (level: LogLevel) =>
    (message: string, fields: Record<string, unknown> = {}) => {
      if (RANK[level] >= minimum) options.write(line(level, message, { ...base, ...fields }, options.now));
    };
  return {
    debug: at("debug"),
    info: at("info"),
    warn: at("warn"),
    error: at("error"),
    child: (fields) => createLogger({ ...options, fields: { ...base, ...fields } }),
  };
}

/**
 * Where every log line of the process ends: parses a line from any writer
 * (a JSON object, or plain text taken as info), drops it below `level`,
 * stamps the time and redacts it again, so no writer can skip rule 29.
 */
export function logSink(options: {
  write: (line: string) => void;
  level?: LogLevel;
  now?: () => Date;
}): (line: string) => void {
  const minimum = RANK[options.level ?? "info"];
  const now = options.now ?? (() => new Date());
  return (text) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    const record =
      typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : { message: text };
    const level = isLevel(record.level) ? record.level : "info";
    if (RANK[level] < minimum) return;
    options.write(line(level, String(record.message ?? ""), record, now));
  };
}
