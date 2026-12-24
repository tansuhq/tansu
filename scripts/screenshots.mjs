#!/usr/bin/env node
// Takes the README's screenshots again (docs/releasing.md):
//   docker build -f apps/server/Dockerfile -t tansu:shots . && node scripts/screenshots.mjs tansu:shots
// Runs the image on a scratch volume, fills it with the invented household of
// scripts/demo-data, and writes docs/assets/screenshots. Nothing else goes in
// them: no real figure, no plugin the image does not hold. E2E_CHROMIUM names
// a local browser; SHOTS_PORT another port than 7090.
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { chromium } from "@playwright/test";

const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
const folder = join(root, "docs/assets/screenshots");
const port = process.env.SHOTS_PORT ?? "7090";
const origin = `http://127.0.0.1:${port}`;
const name = `tansu-shots-${process.pid}`;
const ADMIN = { username: "demo", password: "correct horse battery staple" };
const LOCALE = { language: "en", numberLocale: "en-GB", timeZone: "Europe/Rome" };

const year = new Date().getFullYear();
/** Invented round figures, so that the simulation has all it asks for. Amounts are in cents. */
const CONFIG = {
  fi: { workEnds: `${year + 16}-12`, simulationEnds: `${year + 50}-12`, fundSince: `${year - 8}-01` },
  "country-it": {
    birthMonth: `${year - 40}-06`,
    contributions: 90_000_00,
    contributionsAt: `${year - 1}-12`,
    weeks: 780,
    yearlySalary: 40_000_00,
  },
};
const widget = (id, w, h) => ({ plugin: id.split("/")[0], widget: id.split("/")[1], w, h });
/** Home as somebody would arrange it, instead of every widget in a row. */
const HOME = {
  version: 1,
  items: [
    widget("net-worth/now", 4, 1),
    widget("expenses/this-month", 4, 1),
    widget("fi/progress", 4, 1),
    widget("net-worth/trend", 7, 3),
    widget("expenses/by-category", 5, 3),
    widget("income/monthly", 6, 3),
    widget("expenses/monthly", 6, 3),
  ],
};

const scrollTo = (text) => (page) =>
  page
    .getByText(text)
    .first()
    .evaluate((node) => node.scrollIntoView());

/** Each picture: the page, the colour scheme, and what to do before it is taken. */
const SHOTS = [
  { file: "home", path: "/" },
  { file: "home-arrange", path: "/", before: (page) => page.getByRole("button", { name: "Arrange" }).click() },
  { file: "analysis-light", path: "/p/expenses/analysis" },
  { file: "analysis-dark", path: "/p/expenses/analysis", dark: true },
  { file: "expenses-log", path: "/p/expenses/log" },
  { file: "income", path: "/p/income/log" },
  { file: "net-worth", path: "/p/net-worth/overview" },
  { file: "debts", path: "/p/debts/overview" },
  { file: "investments", path: "/p/investments/overview" },
  { file: "investments-log", path: "/p/investments/transactions" },
  { file: "independence", path: "/p/fi/independence" },
  { file: "independence-years", path: "/p/fi/independence", before: scrollTo("What pays for each year") },
  { file: "settings-plugins", path: "/settings/plugins" },
  { file: "settings-backups", path: "/settings/backups" },
];

const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

async function ready() {
  for (let i = 0; i < 60; i++) {
    const response = await fetch(`${origin}/ready`).catch(() => null);
    if (response?.ok) return;
    await new Promise((done) => setTimeout(done, 1000));
  }
  throw new Error(`${origin}/ready did not answer within 60 s`);
}

/** Sends a request as the browser would, and fails on a refusal. */
async function send(page, method, path, data) {
  const response = await page.request.fetch(`${origin}/api/_tansu/${path}`, {
    method,
    data,
    headers: { "content-type": "application/json" },
  });
  if (!response.ok()) throw new Error(`${path}: ${response.status()} ${await response.text()}`);
}

async function fill(page) {
  await send(page, "POST", "setup", { ...ADMIN, baseCurrency: "EUR", ...LOCALE });
  for (const plugin of ["expenses", "income", "debts", "investments", "net-worth"])
    await send(
      page,
      "POST",
      "import",
      execFileSync(process.execPath, [join(root, "scripts/demo-data/cli.mjs"), "--plugin", plugin], {
        maxBuffer: 2 ** 26,
      }),
    );
  for (const [plugin, config] of Object.entries(CONFIG)) await send(page, "PUT", `plugins/${plugin}/config`, config);
  await send(page, "PUT", "me/preferences/home", { value: HOME });
  await send(page, "PUT", "backups/schedule", { every: "week", time: "03:00", keep: 7 });
  await send(page, "POST", "backups", {});
}

async function shoot(page, { file, path, dark = false, before }) {
  await page.emulateMedia({ colorScheme: dark ? "dark" : "light", reducedMotion: "reduce" });
  await page.goto(`${origin}${path}`);
  await page.waitForLoadState("networkidle");
  // A missing page is drawn as well as any other: its heading tells.
  await page.locator("main h1").first().waitFor();
  if (await page.getByText("Page not found").count()) throw new Error(`${path} is not a page`);
  await page.waitForFunction(() => !document.querySelector("main [aria-busy=true]"));
  await before?.(page);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(folder, `${file}.png`) });
  console.log(`${file}.png`);
}

const image = process.argv[2];
if (!image) {
  console.error("usage: node scripts/screenshots.mjs <image>");
  process.exit(2);
}
docker("run", "-d", "--rm", "--name", name, "-e", "TANSU_UPDATE_CHECK=false", "-p", `127.0.0.1:${port}:7070`, image);
let browser;
try {
  browser = await chromium.launch({
    args: [`--lang=${LOCALE.numberLocale}`],
    env: { ...process.env, LANGUAGE: LOCALE.numberLocale },
    ...(process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {}),
  });
  await ready();
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 2,
    locale: LOCALE.numberLocale,
    timezoneId: LOCALE.timeZone,
  });
  await fill(page);
  // The catalog asks npm what plugins there are: it is below the edge of the picture.
  await page.route("**/api/_tansu/plugins/catalog", (route) => route.abort());
  for (const shot of SHOTS) await shoot(page, shot);
} finally {
  await browser?.close();
  // `--rm` also removes the scratch volume.
  docker("rm", "-f", "-v", name);
}
