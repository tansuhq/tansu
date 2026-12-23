import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";

// What every test needs of an instance, fresh or already used by the test
// before it. Every value is synthetic.

export const ADMIN = { username: "smoke-admin", password: "correct horse battery staple" };

/** Fills the setup wizard, which leaves the browser signed in on Home. */
export async function setUp(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { name: "Set up Tansu" })).toBeVisible();
  await page.getByLabel("Administrator username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByLabel("Base currency").selectOption("EUR");
  await page.getByLabel("Number format").fill("en-GB");
  await page.getByLabel("Time zone").fill("Europe/Rome");
  await page.getByRole("button", { name: "Create the administrator" }).click();
  await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
}

export async function logIn(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { name: "Log in to Tansu" })).toBeVisible();
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
}

/** Signs in, setting the instance up first if nobody has. */
export async function enter(page: Page): Promise<void> {
  await page.goto("/");
  const setup = page.getByRole("heading", { name: "Set up Tansu" });
  await expect(setup.or(page.getByRole("heading", { name: "Log in to Tansu" }))).toBeVisible();
  await ((await setup.isVisible()) ? setUp(page) : logIn(page));
}

/** Imports the invented household into every plugin that takes one. */
export async function importHousehold(page: Page): Promise<void> {
  const cli = join(import.meta.dirname, "../scripts/demo-data/cli.mjs");
  for (const plugin of ["expenses", "income", "debts", "investments", "net-worth"]) {
    const data = execFileSync(process.execPath, [cli, "--plugin", plugin], { encoding: "utf8", maxBuffer: 2 ** 26 });
    const response = await page.request.post("/api/_tansu/import", {
      data,
      headers: { "content-type": "application/json" },
    });
    expect(response.ok(), `import of ${plugin}: ${response.status()}`).toBe(true);
  }
}
