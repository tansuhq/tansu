import type { SessionUser } from "../auth/client.ts";

// Settings is split into sections, each under /settings/<section>. Later
// slices fill them: users (M2-02), plugins' install dialog (M2-07),
// appearance (M2-19), backups (M2-10), the update check (M2-22). Account
// (M2-03) is everyone's: who is signed in, and their passkeys. So is
// Sidebar (M2-18): each user's own order and hidden entries.

export const SECTIONS = ["instance", "users", "plugins", "appearance", "backups", "account", "sidebar"] as const;
export type Section = (typeof SECTIONS)[number];

export const isSection = (value: string): value is Section => (SECTIONS as readonly string[]).includes(value);

/**
 * The sections `role` may open. The instance, its users and backups are the
 * admin's; anyone may open Plugins when a plugin has settings fields their
 * role sees, and everyone has Appearance, Sidebar and Account.
 */
export function sectionsFor(role: SessionUser["role"], hasPluginSettings: boolean): readonly Section[] {
  if (role === "admin") return SECTIONS;
  return hasPluginSettings ? ["plugins", "appearance", "account", "sidebar"] : ["appearance", "account", "sidebar"];
}

export const sectionHref = (section: Section): string => `/settings/${section}`;

export type SectionChoice = { show: "section"; section: Section } | { show: "forbidden" } | { show: "empty" };

/** What /settings or /settings/<asked> shows to someone who may open `visible`. */
export function pickSection(visible: readonly Section[], asked: Section | undefined): SectionChoice {
  if (asked) return visible.includes(asked) ? { show: "section", section: asked } : { show: "forbidden" };
  const first = visible[0];
  return first ? { show: "section", section: first } : { show: "empty" };
}
