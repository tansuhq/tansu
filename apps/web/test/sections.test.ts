import { describe, expect, it } from "vitest";
import { pickSection, SECTIONS, sectionHref, sectionsFor } from "../src/settings/sections.ts";

describe("the settings sections", () => {
  it("are seven, in a fixed order", () => {
    expect(SECTIONS).toEqual(["instance", "users", "plugins", "appearance", "backups", "account", "sidebar"]);
  });

  it("are all an admin's", () => {
    expect(sectionsFor("admin", false)).toEqual(SECTIONS);
    expect(sectionsFor("admin", true)).toEqual(SECTIONS);
  });

  it("give an editor or a viewer Appearance, Account and Sidebar, and Plugins only when a plugin has settings they may see", () => {
    for (const role of ["editor", "viewer"] as const) {
      expect(sectionsFor(role, true)).toEqual(["plugins", "appearance", "account", "sidebar"]);
      expect(sectionsFor(role, false)).toEqual(["appearance", "account", "sidebar"]);
    }
  });

  it("link each section", () => {
    expect(sectionHref("backups")).toBe("/settings/backups");
  });

  it("open the asked section, the first visible one for /settings, or say it is not allowed", () => {
    const admin = sectionsFor("admin", false);
    expect(pickSection(admin, undefined)).toEqual({ show: "section", section: "instance" });
    expect(pickSection(admin, "users")).toEqual({ show: "section", section: "users" });
    const editor = sectionsFor("editor", true);
    expect(pickSection(editor, undefined)).toEqual({ show: "section", section: "plugins" });
    expect(pickSection(editor, "backups")).toEqual({ show: "forbidden" });
    expect(pickSection(sectionsFor("viewer", false), undefined)).toEqual({ show: "section", section: "appearance" });
    expect(pickSection([], undefined)).toEqual({ show: "empty" });
    expect(pickSection([], "instance")).toEqual({ show: "forbidden" });
  });
});
