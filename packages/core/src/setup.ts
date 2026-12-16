import type { Instance } from "@tansuhq/sdk";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { PasswordHasher } from "./auth/password.ts";
import { users } from "./auth/schema.ts";
import { PasswordSchema, type User, UsernameSchema } from "./auth/users.ts";
import type { Database } from "./database.ts";
import { settings } from "./settings/schema.ts";
import { transaction } from "./transaction.ts";

// First boot (M1-11): while no admin exists, one request creates the admin
// and the instance settings. The insert carries its own guard, so two
// setups racing, in one process or two, still create one admin.

export const LANGUAGES = ["en", "it"] as const;
export type Language = (typeof LANGUAGES)[number];

/** The instance settings: what plugins see as `api.instance`, plus the default UI language. */
export type InstanceSettings = Instance & { language: Language };

/** The owner of the core's own rows in `_tansu_settings`; a plugin id cannot start with `_`. */
export const CORE_SETTINGS_OWNER = "_tansu";
const INSTANCE_KEY = "instance";

export type SetupInput = {
  username: string;
  password: string;
  baseCurrency: string;
  language: string;
  numberLocale: string;
  timeZone: string;
};

/** Per field, a short code the shell turns into a message (`setup.errors.<code>`). */
export type SetupFieldErrors = Partial<Record<keyof SetupInput, string>>;

const InputSchema = z.object({
  username: z.string(),
  password: z.string(),
  baseCurrency: z.string(),
  language: z.string(),
  numberLocale: z.string(),
  timeZone: z.string(),
});

/** The currency's minor-unit exponent as Intl knows it, or null for a code that is not ISO 4217. */
export function currencyExponent(code: string): number | null {
  if (!/^[A-Z]{3}$/.test(code) || !Intl.supportedValuesOf("currency").includes(code)) return null;
  return (
    new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits ?? 2
  );
}

/** The canonical form of a BCP 47 locale that Intl can format numbers in, or null. */
export function numberLocale(tag: string): string | null {
  try {
    const [canonical] = Intl.getCanonicalLocales(tag);
    return canonical && Intl.NumberFormat.supportedLocalesOf(canonical).length > 0 ? canonical : null;
  } catch {
    return null;
  }
}

/** The canonical name of an IANA time zone, or null. */
export function timeZone(name: string): string | null {
  if (!name) return null;
  try {
    return new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** Checks a setup request; on success, the admin's credentials and the instance settings. */
export function checkSetup(
  body: unknown,
):
  | { ok: true; username: string; password: string; instance: InstanceSettings }
  | { ok: false; fields: SetupFieldErrors } {
  const input = InputSchema.safeParse(body);
  if (!input.success) {
    const fields: SetupFieldErrors = {};
    for (const issue of input.error.issues) {
      const field = issue.path[0];
      if (typeof field === "string") fields[field as keyof SetupInput] = "required";
    }
    return { ok: false, fields };
  }
  const { username, password, baseCurrency, language, numberLocale: locale, timeZone: zone } = input.data;
  const fields: SetupFieldErrors = {};
  const name = UsernameSchema.safeParse(username);
  if (!name.success) fields.username = "username";
  if (!PasswordSchema.safeParse(password).success) fields.password = "password";
  const exponent = currencyExponent(baseCurrency);
  if (exponent === null) fields.baseCurrency = "currency";
  if (!(LANGUAGES as readonly string[]).includes(language)) fields.language = "language";
  const canonicalLocale = numberLocale(locale);
  if (canonicalLocale === null) fields.numberLocale = "locale";
  const canonicalZone = timeZone(zone);
  if (canonicalZone === null) fields.timeZone = "timeZone";
  if (Object.keys(fields).length > 0 || !name.success) return { ok: false, fields };
  return {
    ok: true,
    username: name.data,
    password,
    instance: {
      baseCurrency,
      currencyExponent: exponent as number,
      numberLocale: canonicalLocale as string,
      timeZone: canonicalZone as string,
      language: language as Language,
    },
  };
}

export async function adminExists(db: Database): Promise<boolean> {
  const row = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin")).limit(1).get();
  return row !== undefined;
}

/** The stored instance settings, or null before setup. */
export async function readInstanceSettings(db: Database): Promise<InstanceSettings | null> {
  const row = await db
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.owner, CORE_SETTINGS_OWNER), eq(settings.key, INSTANCE_KEY)))
    .get();
  return row ? (JSON.parse(row.value) as InstanceSettings) : null;
}

// One setup at a time in this process: the transaction below must not
// interleave with another on the same connection.
let queue: Promise<unknown> = Promise.resolve();

/**
 * Creates the admin and stores the instance settings, unless an admin
 * already exists: then null, and nothing is written.
 */
export function runSetup(
  db: Database,
  hasher: PasswordHasher,
  input: { username: string; password: string; instance: InstanceSettings },
  now: () => Date = () => new Date(),
): Promise<User | null> {
  const run = async (): Promise<User | null> => {
    if (await adminExists(db)) return null;
    const passwordHash = await hasher.hash(input.password);
    return transaction(db, async (tx) => {
      const stamp = now().toISOString();
      // The guard lives in the statement itself, so a second process
      // racing this one inserts nothing.
      const created = (await tx.get(sql`
        INSERT INTO _tansu_users (username, password_hash, role, created_at, updated_at)
        SELECT ${input.username}, ${passwordHash}, 'admin', ${stamp}, ${stamp}
        WHERE NOT EXISTS (SELECT 1 FROM _tansu_users WHERE role = 'admin')
        RETURNING id, username, role`)) as User | undefined;
      if (!created) return null;
      const value = JSON.stringify(input.instance);
      await tx
        .insert(settings)
        .values({ owner: CORE_SETTINGS_OWNER, key: INSTANCE_KEY, value, updatedAt: stamp })
        .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt: stamp } });
      return { id: created.id, username: created.username, role: created.role };
    });
  };
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
}
