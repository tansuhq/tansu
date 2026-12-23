import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { enter, importHousehold } from "./instance.ts";

// axe on every screen of the shell and every page the running plugins
// declare, light and dark, on the invented household: WCAG A and AA, and its
// best practices (one main heading, landmarks, heading order). A page added
// to a plugin is checked without touching this file. What axe cannot decide
// (contrast over a chart, for one) it leaves out of its violations.

const SETTINGS = ["instance", "users", "plugins", "appearance", "backups", "account", "sidebar"];

/** One line per element at fault, so a failure says what to fix and where. */
async function problems(page: Page, where: string): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  return violations.flatMap(({ id, nodes }) =>
    nodes.map(
      (node) =>
        `${where}: ${id}: ${node.target.join(" ")}: ${node.any[0]?.message ?? node.all[0]?.message ?? node.none[0]?.message}`,
    ),
  );
}

async function settled(page: Page, path: string): Promise<void> {
  await page.goto(path);
  // Every request answered first: until the catalog arrives a plugin's page is not found.
  await page.waitForLoadState("networkidle");
  await expect(page.locator("main h1").first()).toBeVisible();
  await expect(page.locator("main [aria-busy=true]")).toHaveCount(0);
}

test("every screen passes axe, light and dark", async ({ context, page }) => {
  test.setTimeout(240_000);
  const found: string[] = [];
  const check = async (on: Page, where: string) => {
    for (const colorScheme of ["light", "dark"] as const) {
      await on.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await expect(on.locator(`html[data-mode="${colorScheme}"]`)).toHaveCount(1);
      found.push(...(await problems(on, `${where} (${colorScheme})`)));
    }
  };

  await page.goto("/");
  await expect(page.locator("h1").first()).toBeVisible();
  await check(page, "signed out");

  await enter(page);
  await importHousehold(page);
  const response = await page.request.get("/api/_tansu/ui");
  const catalog = (await response.json()) as { pages: { plugin: string; id: string }[] };
  expect(catalog.pages.length).toBeGreaterThan(10);

  const paths = [
    "/",
    ...SETTINGS.map((section) => `/settings/${section}`),
    "/settings/plugins/fi",
    ...catalog.pages.map(({ plugin, id }) => `/p/${plugin}/${id}`),
  ];
  // A few tabs side by side: most of the time is spent waiting for each page.
  const tabs = [page, await context.newPage(), await context.newPage()];
  await Promise.all(
    tabs.map(async (tab) => {
      for (let path = paths.shift(); path; path = paths.shift()) {
        await settled(tab, path);
        await check(tab, path);
      }
    }),
  );
  expect(found.sort()).toEqual([]);
});
