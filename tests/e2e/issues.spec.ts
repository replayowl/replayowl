// Errors and rage clicks recorded in the demo shop become issues: grouped across sessions, listed on
// the Issues page, and linked to the replay at the moment they happened. Also checks single-page app
// navigation (pushState) as a searchable page.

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

interface IssueItem { fingerprint: string; kind: string; title: string; path: string; sessions: number; recentSessions: number; occurrences: number }

test("errors and rage clicks become issues", async ({ browser }) => {
  // Session 1: the failing button once, a client-side navigation, then a burst of clicks on it.
  const ctx1 = await browser.newContext();
  const p1 = await ctx1.newPage();
  await p1.goto(base + "/demo/product.html");
  await p1.waitForTimeout(600);
  await p1.click("#buggy-btn");
  // Long enough after the first click that the burst below does not start with it, and the replay link
  // below (3 seconds before the burst) lands after the start.
  await p1.waitForTimeout(2500);
  await p1.evaluate(() => history.pushState({}, "", "/demo/spa/orders?tab=1"));
  await p1.waitForTimeout(300);
  for (let i = 0; i < 3; i++) await p1.click("#buggy-btn", { delay: 20 });
  await p1.waitForTimeout(300);
  await p1.goto("about:blank");

  // Session 2: the failing button once.
  const ctx2 = await browser.newContext();
  const p2 = await ctx2.newPage();
  await p2.goto(base + "/demo/product.html");
  await p2.waitForTimeout(600);
  await p2.click("#buggy-btn");
  await p2.waitForTimeout(300);
  await p2.goto("about:blank");

  const viewer = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await signIn(viewer, base);
  const issues = async (): Promise<IssueItem[]> => (await (await viewer.request.get(base + "/api/issues")).json()).issues;
  await expect.poll(async () => (await issues()).map((i) => i.kind + ":" + i.recentSessions).sort().join(" "), { timeout: 20_000 }).toBe("error:2 error:2 rage:1");
  const list = await issues();
  const payment = list.find((i) => i.title.startsWith("Payment widget failed to load"))!;
  const crash = list.find((i) => i.title.includes("Demo crash"))!;
  const rage = list.find((i) => i.kind === "rage")!;
  // Four clicks in session 1, one in session 2.
  expect(payment.occurrences).toBe(5);
  expect(crash.occurrences).toBe(5);
  expect(payment.path).toBe("/demo/product.html");
  expect(rage.title).toBe("Rage clicks on “Buggy button”");
  expect(rage.path).toBe("/demo/spa/orders");

  // The pushState address is a page of session 1: searchable and its last address.
  const found = (await (await viewer.request.get(base + "/api/sessions?url=/demo/spa/orders&urlMode=exact")).json()).sessions;
  expect(found).toHaveLength(1);
  expect(found[0].pages).toBe(2);
  expect(found[0].lastUrl).toBe(base + "/demo/spa/orders?tab=1");

  // Issues page: three rows; the rage issue opens its detail with the one session.
  await viewer.click("#nav-issues");
  await expect(viewer).toHaveURL(base + "/issues");
  await expect(viewer.locator("a.irow")).toHaveCount(3);
  await expect(viewer.locator("a.irow").first()).toContainText("Error");
  await viewer.locator(`a.irow[data-fp="${rage.fingerprint}"]`).click();
  await expect(viewer.locator("#d-title")).toHaveText(rage.title);
  await expect(viewer.locator("#d-stats")).toContainText("Sessions1");
  await expect(viewer.locator("a.orow")).toHaveCount(1);
  await expect(viewer.locator("a.orow")).toContainText("/demo/spa/orders");

  // Back to the list, then the error issue in the session list filter.
  await viewer.goBack();
  await expect(viewer.locator("a.irow")).toHaveCount(3);
  await viewer.goto(base + "/issues?fp=" + payment.fingerprint);
  await expect(viewer.locator("a.orow")).toHaveCount(2);
  await viewer.click("#d-list");
  await expect(viewer).toHaveURL(base + "/?issue=" + payment.fingerprint);
  await expect(viewer.locator("a.row")).toHaveCount(2);
  await expect(viewer.locator("#subtitle")).toContainText("Visits with this issue");

  // The replay link opens a few seconds before the rage clicks, on the client-side address.
  await viewer.goto(base + "/issues?fp=" + rage.fingerprint);
  const href = await viewer.locator("a.orow").getAttribute("href");
  expect(href).toMatch(/\/replay\?id=[\w-]+&at=\d{13}$/);
  await viewer.goto(base + href!.replace("&at=", "&autoplay=0&at="));
  await expect(viewer.locator("#title")).toHaveText("/demo/product.html");
  const at = Number(href!.split("at=")[1]);
  // Where the replay stands relative to the linked moment, once the session has loaded.
  const offset = () => viewer.evaluate(() => {
    const r = (window as any).replayer;
    return r && r.time > 0 ? r.timeline.t0 + r.time : null;
  });
  await expect.poll(async () => { const t = await offset(); return t === null ? null : Math.abs(t + 3000 - at) < 50; }).toBe(true);
  // That is before the pushState; the address bar follows it once playback passes it.
  await expect(viewer.locator("#url")).toHaveText(base + "/demo/product.html");
  await viewer.evaluate((t) => { const r = (window as any).replayer; r.seek(t - r.timeline.t0); }, at);
  await expect(viewer.locator("#url")).toHaveText(base + "/demo/spa/orders?tab=1");
  await expect(viewer.locator("#events")).toContainText("Opened /demo/spa/orders?tab=1");

  await ctx1.close();
  await ctx2.close();
});
