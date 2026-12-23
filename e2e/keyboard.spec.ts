import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { ADMIN, enter, importHousehold } from "./instance.ts";

// The shell with the keyboard alone, and what a screen reader is told: what
// axe cannot judge (rule 34). Nothing here clicks.

const main = (page: Page) => page.getByRole("main");

test.beforeEach(async ({ page }) => {
  await enter(page);
  await importHousehold(page);
});

test("log in, skip the menu, change page", async ({ page }) => {
  await page.getByRole("button", { name: "Log out" }).press("Enter");
  await expect(page).toHaveTitle("Log in to Tansu · Tansu");
  await page.getByLabel("Username").focus();
  await page.keyboard.type(ADMIN.username);
  await page.keyboard.press("Tab");
  await page.keyboard.type(ADMIN.password);
  await page.keyboard.press("Enter");
  await expect(page).toHaveTitle("Home · Tansu");

  await page.reload();
  await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to the content" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(main(page)).toBeFocused();

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings" }).press("Enter");
  await expect(page).toHaveTitle("Settings · Tansu");
  await expect(main(page)).toBeFocused();
  await expect(main(page)).toHaveAccessibleName("Settings");
});

test("a form says what is wrong and where", async ({ page }) => {
  await page.goto("/p/expenses/log");
  const form = page.locator("main form").first();
  await form.getByRole("button", { name: "Add" }).press("Enter");
  const wrong = form.locator("[aria-invalid=true]").first();
  await expect(wrong).toBeFocused();
  await expect(wrong).toHaveAccessibleDescription(/\S/);
});

test("a dialog holds the focus and gives it back", async ({ page }) => {
  await page.goto("/p/expenses/log");
  const edit = page.getByRole("button", { name: "Edit" }).first();
  await edit.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((node) => node.matches(":modal") && node.contains(document.activeElement))).toBe(true);
  // Round the dialog more than once: the focus may rest on the browser's own controls, never on the page behind.
  for (let step = 0; step < 25; step++) {
    await page.keyboard.press("Tab");
    expect(
      await dialog.evaluate(
        (node) => document.activeElement === document.body || node.contains(document.activeElement),
      ),
    ).toBe(true);
  }
  expect((await new AxeBuilder({ page }).analyze()).violations.map(({ id }) => id)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(edit).toBeFocused();
});

test("a chart has its numbers as a table", async ({ page }) => {
  await page.goto("/p/expenses/analysis");
  const table = page.getByRole("table", { name: "Spending by month" });
  await expect(table.getByRole("row")).not.toHaveCount(0);
  await expect(table.getByRole("columnheader").first()).toHaveText(/\S/);
});

test("no page is wider than a small phone, or than a screen at 400%", async ({ context, page }) => {
  const response = await page.request.get("/api/_tansu/ui");
  const { pages } = (await response.json()) as { pages: { plugin: string; id: string }[] };
  const settings = ["instance", "users", "plugins", "appearance", "backups", "account", "sidebar"];
  const wide: string[] = [];
  const paths = [
    "/",
    ...settings.map((section) => `/settings/${section}`),
    ...pages.map(({ plugin, id }) => `/p/${plugin}/${id}`),
  ];
  const tabs = [page, await context.newPage(), await context.newPage()];
  await Promise.all(
    tabs.map(async (tab) => {
      await tab.setViewportSize({ width: 320, height: 640 });
      for (let path = paths.shift(); path; path = paths.shift()) {
        await tab.goto(path);
        await tab.waitForLoadState("networkidle");
        const extra = await tab.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        if (extra > 0) wide.push(`${path}: ${extra} px`);
      }
    }),
  );
  expect(wide).toEqual([]);
});

test("the diagnostics file is read on the page, then saved as it was read", async ({ page }) => {
  await page.goto("/settings/instance");
  await page.getByRole("button", { name: "Show the file" }).press("Enter");
  const shown = page.getByRole("region", { name: "Diagnostics file" }).locator("pre");
  await expect(shown).toContainText('"bundle": 1');
  // The box scrolls with the keyboard, so it takes the focus.
  await page.keyboard.press("Tab");
  await expect(shown).toBeFocused();
  const saved = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download the file" }).press("Enter");
  const download = await saved;
  expect(download.suggestedFilename()).toMatch(/^tansu-diagnostics-\d{4}-\d{2}-\d{2}\.json$/);
  const text = readFileSync(await download.path(), "utf8");
  expect(text).toBe(await shown.textContent());
  expect(text).not.toContain(ADMIN.username);
});
