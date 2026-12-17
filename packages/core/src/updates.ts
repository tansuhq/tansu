import { and, eq } from "drizzle-orm";
import type { Hono } from "hono";
import semver from "semver";
import { z } from "zod";
import { type ApiEnv, requireRole } from "./auth/http.ts";
import type { Database } from "./database.ts";
import { settings } from "./settings/schema.ts";

// The update check (M2-22, ADR 0015): once a day, a GET of a static JSON
// file. Nothing goes with it: no query string, no instance id, no cookie,
// and a User-Agent without a version. The comparison happens here.

/**
 * Where the release workflow will publish the version manifest. Provisional
 * (ADR 0015): the organisation's GitHub Pages. Its host sees the instance's
 * IP address, and docs/operations.md says so.
 */
export const UPDATE_MANIFEST_URL = "https://tansuhq.github.io/tansu/versions.json";

/** The manifest: the latest release, and optionally its release notes. */
const ManifestSchema = z.object({
  latest: z.string().refine((value) => semver.valid(value) !== null),
  notes: z
    .string()
    .refine((value) => value.startsWith("https://") && URL.canParse(value))
    .optional(),
});

export type UpdateStatus = "newer" | "current" | "ahead" | "failed";

export type UpdateCheck = {
  checkedAt: string;
  current: string;
  latest: string | null;
  notes: string | null;
  status: UpdateStatus;
};

const TIMEOUT_MS = 10_000;

/** Fetches the manifest and compares its latest release with `current`; never throws. */
export async function checkForUpdates(options: {
  fetch: typeof fetch;
  current: string;
  now: () => Date;
  url?: string;
}): Promise<UpdateCheck> {
  const { current } = options;
  const failed = (): UpdateCheck => ({
    checkedAt: options.now().toISOString(),
    current,
    latest: null,
    notes: null,
    status: "failed",
  });
  let body: unknown;
  try {
    const response = await options.fetch(options.url ?? UPDATE_MANIFEST_URL, {
      method: "GET",
      credentials: "omit",
      redirect: "follow",
      headers: { accept: "application/json", "user-agent": "tansu" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return failed();
    body = await response.json();
  } catch {
    return failed();
  }
  const parsed = ManifestSchema.safeParse(body);
  if (!parsed.success) return failed();
  const { latest, notes } = parsed.data;
  const order = semver.compare(latest, current);
  return {
    checkedAt: options.now().toISOString(),
    current,
    latest,
    notes: notes ?? null,
    status: order > 0 ? "newer" : order === 0 ? "current" : "ahead",
  };
}

// Stored with the instance's own settings, so the admin sees the last
// result after a restart.
const OWNER = "tansu";
const KEY = "update-check";

const StoredSchema = z.object({
  checkedAt: z.string(),
  current: z.string(),
  latest: z.string().nullable(),
  notes: z.string().nullable(),
  status: z.enum(["newer", "current", "ahead", "failed"]),
});

/** The last stored check, or null when there is none or it no longer reads. */
export async function readUpdateCheck(db: Database): Promise<UpdateCheck | null> {
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.owner, OWNER), eq(settings.key, KEY)));
  if (!row) return null;
  try {
    const parsed = StoredSchema.safeParse(JSON.parse(row.value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function writeUpdateCheck(db: Database, check: UpdateCheck): Promise<void> {
  const value = JSON.stringify(check);
  await db
    .insert(settings)
    .values({ owner: OWNER, key: KEY, value, updatedAt: check.checkedAt })
    .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt: check.checkedAt } });
}

/**
 * GET /api/_tansu/instance/updates, for the admin: whether the check is on,
 * this version, and the last check's result. A result from an older version
 * of Tansu is compared again with this one.
 */
export function updateRoutes(api: Hono<ApiEnv>, options: { db: Database; enabled: boolean; current: string }): void {
  api.get("/_tansu/instance/updates", requireRole("admin"), async (c) => {
    const { enabled, current } = options;
    const stored = enabled ? await readUpdateCheck(options.db) : null;
    const latest = stored?.latest ?? null;
    let status: UpdateStatus | null = stored?.status ?? null;
    if (latest && stored?.current !== current) {
      const order = semver.compare(latest, current);
      status = order > 0 ? "newer" : order === 0 ? "current" : "ahead";
    }
    return c.json({
      enabled,
      current,
      latest,
      notes: stored?.notes ?? null,
      status,
      checkedAt: stored?.checkedAt ?? null,
    });
  });
}
