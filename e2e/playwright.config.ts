import { defineConfig } from "@playwright/test";

// The docker smoke test (M1-26): one browser, one worker, against the
// container scripts/e2e-smoke.sh starts. E2E_CHROMIUM points at a browser
// already on the machine; otherwise `npx playwright install chromium`.
export default defineConfig({
  testDir: ".",
  // The smoke test needs a fresh instance; the other tests take what it leaves.
  // `dist` holds what the typecheck writes, on a machine that ran it.
  projects: [
    { name: "smoke", testMatch: "**/smoke.spec.ts", testIgnore: "dist/**" },
    { name: "rest", testIgnore: ["dist/**", "**/smoke.spec.ts"], dependencies: ["smoke"] },
  ],
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://127.0.0.1:7070",
    locale: "en-US",
    trace: "off",
    launchOptions: process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {},
  },
});
