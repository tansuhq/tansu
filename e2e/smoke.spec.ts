import { expect, type Page, test } from "@playwright/test";

// The walking skeleton as a user meets it (M1-26): set up a fresh instance,
// log in, install the fixture plugin from the local registry through the
// catalog and the install dialog, wait for the restart, then find its sidebar entry, page, Home widget and settings form.
// Every value is synthetic.

const ADMIN = { username: "smoke-admin", password: "correct horse battery staple" };
const PLUGIN = "tansu-plugin-e2e-fixture";

async function waitForRestart(page: Page) {
  // The server answers 202, exits and comes back under the supervisor; the
  // catalog lists the plugin once the new process has loaded it.
  await expect
    .poll(
      async () => {
        const response = await page.request.get("/api/_tansu/ui").catch(() => null);
        if (!response?.ok()) return [];
        const catalog = (await response.json()) as { pages?: { plugin: string }[] };
        return (catalog.pages ?? []).map((entry) => entry.plugin);
      },
      { timeout: 90_000, intervals: [1000] },
    )
    .toContain("e2e-fixture");
}

test("set up, log in, install a plugin and use it", async ({ page }) => {
  await page.goto("/");

  await test.step("the setup wizard creates the administrator", async () => {
    await expect(page.getByRole("heading", { name: "Set up Tansu" })).toBeVisible();
    await page.getByLabel("Administrator username").fill(ADMIN.username);
    await page.getByLabel("Password").fill(ADMIN.password);
    await page.getByLabel("Base currency").selectOption("EUR");
    await page.getByLabel("Number format").fill("en-GB");
    await page.getByLabel("Time zone").fill("Europe/Rome");
    await page.getByRole("button", { name: "Create the administrator" }).click();
    await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
  });

  await test.step("logging out and in again works", async () => {
    await page.getByRole("button", { name: "Log out" }).click();
    await expect(page.getByRole("heading", { name: "Log in to Tansu" })).toBeVisible();
    await page.getByLabel("Username").fill(ADMIN.username);
    await page.getByLabel("Password").fill(ADMIN.password);
    await page.getByRole("button", { name: "Log in" }).click();
    await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
  });

  await test.step("the catalog lists the plugin and the dialog installs it", async () => {
    await page.goto("/settings/plugins");
    const row = page.getByRole("listitem").filter({ hasText: PLUGIN });
    await expect(row).toContainText("Not verified");
    await row.getByRole("button", { name: "Install" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: `Install ${PLUGIN} 1.0.0` })).toBeVisible();
    await expect(dialog).toContainText("full access to all the data");
    await dialog.getByRole("button", { name: "Install" }).click();
    // npm runs, the server answers 202, exits and comes back under the supervisor.
    await expect(dialog.getByText(`${PLUGIN} 1.0.0 is installed and running.`)).toBeVisible({ timeout: 120_000 });
    await dialog.getByRole("button", { name: "Reload Tansu" }).click();
    await waitForRestart(page);
  });

  const nav = page.getByRole("navigation", { name: "Main" });

  await test.step("its sidebar entry and declarative page", async () => {
    await page.goto("/");
    await nav.getByRole("link", { name: "Fixture board" }).click();
    await expect(page).toHaveURL(/\/p\/e2e-fixture\/board$/);
    await expect(page.getByRole("heading", { name: "Fixture board" })).toBeVisible();
    await expect(page.getByText("Fixture count")).toBeVisible();
    await expect(page.getByText("42", { exact: true })).toBeVisible();
  });

  await test.step("its Home widget", async () => {
    await nav.getByRole("link", { name: "Home" }).click();
    await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
    await expect(page.getByText("Fixture count")).toBeVisible();
    await expect(page.getByText("42", { exact: true })).toBeVisible();
  });

  await test.step("its settings form", async () => {
    await page.goto("/settings/plugins/e2e-fixture");
    await expect(page.getByLabel("Board label")).toBeVisible();
    await page.getByLabel("Board label").fill("Smoke");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Saved.")).toBeVisible();
  });

  await test.step("on a phone the sidebar waits behind the menu button", async () => {
    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto("/");
    const menu = page.getByRole("button", { name: "Menu" });
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(nav).toBeHidden();
    await menu.click();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    await expect(nav).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(nav).toBeHidden();
    await expect(menu).toBeFocused();
    await menu.click();
    await nav.getByRole("link", { name: "Fixture board" }).click();
    await expect(page.getByRole("heading", { name: "Fixture board" })).toBeVisible();
    await expect(nav).toBeHidden();
    await expect(menu).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(nav).toBeVisible();
    await expect(menu).toBeHidden();
  });
});
