// An empty dashboard: the install guide, the live check for the first recording, and what follows it.

import { expect, test } from "@playwright/test";
import { signIn } from "./auth.ts";
import { startTarget, type Target } from "./target.ts";

let target: Target;
let base = "";

test.beforeAll(async () => {
  target = await startTarget();
  base = target.base;
});

test.afterAll(async () => {
  await target.stop();
});

test("install guide until the first recording arrives", async ({ browser }) => {
  const viewer = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await signIn(viewer, base);
  const checks: string[] = [];
  viewer.on("request", (r) => {
    if (/\/api\/sessions\?limit=1$/.test(r.url())) checks.push(r.url());
  });
  await viewer.goto(base + "/");
  await expect(viewer.locator(".setup h2")).toHaveText("Record your first session");
  await expect(viewer.locator(".setup-code")).toContainText(base + "/recorder.js");
  await expect(viewer.locator(".setup-status")).toContainText("Waiting for the first recording");
  await expect(viewer.locator("#search-form")).toBeHidden();
  await viewer.getByRole("button", { name: "Next.js" }).click();
  await expect(viewer.locator(".setup-code")).toContainText('strategy="afterInteractive"');
  await expect(viewer.locator(".setup-platforms [aria-pressed=true]")).toHaveText("Next.js");
  // No sideways scrolling on a phone.
  expect(await viewer.evaluate(() => [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.tagName + "." + e.className + "#" + e.id))).toEqual([]);

  const visitor = await browser.newPage();
  await visitor.goto(base + "/demo/index.html");
  await expect(viewer.locator(".setup-done")).toContainText("Your first recording is here", { timeout: 20_000 });
  await expect(viewer.locator(".setup")).toHaveCount(0);
  await expect(viewer.locator("a.row")).toHaveCount(1);
  await expect(viewer.locator("#search-form")).toBeVisible();

  // The check has stopped: the list keeps refreshing, but nothing asks for the first recording again.
  const before = checks.length;
  expect(before).toBeGreaterThan(0);
  await viewer.waitForTimeout(7000);
  expect(checks.length).toBe(before);

  await viewer.getByRole("link", { name: "Watch it" }).click();
  await expect(viewer).toHaveURL(/\/replay\?id=/);
  await visitor.close();
  await viewer.close();
});
