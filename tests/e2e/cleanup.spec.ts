// The session list's Clean up dialog: counts the sessions a policy matches and deletes them.

import { expect, test } from "@playwright/test";
import { signIn } from "./auth.ts";
import { startTarget, type Target } from "./target.ts";

let target: Target;

test.beforeAll(async () => {
  target = await startTarget();
});

test.afterAll(async () => {
  await target.stop();
});

test("clean up deletes the sessions that match", async ({ browser }) => {
  // Two short visits in separate tabs make two sessions.
  for (let i = 0; i < 2; i++) {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto(target.base + "/demo/index.html");
    await page.waitForTimeout(500);
    await page.click("#add-lantern");
    await page.goto("about:blank");
    await page.waitForTimeout(1000);
    await ctx.close();
  }

  const viewer = await browser.newPage();
  const errors: string[] = [];
  viewer.on("pageerror", (e) => errors.push(e.message));
  await signIn(viewer, target.base);
  await expect(viewer.locator("#sessions a.row")).toHaveCount(2);

  await viewer.click("#cleanup-btn");
  await expect(viewer.locator("#cleanup-auto")).toContainText("Automatic cleanup is off");
  await expect(viewer.locator("#cleanup-submit")).toBeDisabled();
  // Nothing is a year old yet.
  await viewer.fill("#cleanup-age", "365");
  await expect(viewer.locator("#cleanup-count")).toHaveText("No sessions match.");
  await expect(viewer.locator("#cleanup-submit")).toBeDisabled();
  // Everything idle for more than a millisecond or so.
  await viewer.fill("#cleanup-age", "");
  await viewer.fill("#cleanup-inactive", "0.00000001");
  await expect(viewer.locator("#cleanup-count")).toHaveText("2 sessions match.");
  await expect(viewer.locator("#cleanup-submit")).toHaveText("Delete 2 sessions");
  viewer.once("dialog", (d) => d.accept());
  await viewer.click("#cleanup-submit");
  await expect(viewer.locator("#cleanup-ok")).toHaveText("Deleted 2 sessions.");
  await expect(viewer.locator("#cleanup-count")).toHaveText("No sessions match.");
  await viewer.click("#cleanup-cancel");
  await expect(viewer.locator("#sessions a.row")).toHaveCount(0);
  expect((await (await viewer.request.get(target.base + "/api/sessions")).json()).sessions).toEqual([]);
  expect(errors).toEqual([]);
});
