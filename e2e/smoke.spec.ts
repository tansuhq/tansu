import { expect, type Page, test } from "@playwright/test";

// The walking skeleton as a user meets it (M1-26): set up a fresh instance,
// log in, install the fixture plugin from the local registry, wait for the
// restart, then find its sidebar entry, page, Home widget and settings form.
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

  await test.step("the API installs the plugin and the server restarts", async () => {
    // page.request shares the browser's session cookie.
    const response = await page.request.post("/api/_tansu/plugins/install", {
      data: { name: PLUGIN, version: "1.0.0" },
    });
    expect(response.status(), await response.text()).toBe(202);
    expect(await response.json()).toMatchObject({ package: PLUGIN, version: "1.0.0", pluginId: "e2e-fixture" });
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
});
