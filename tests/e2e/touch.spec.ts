// Records a visit on an emulated phone (taps, a two-finger pinch) and checks that every finger is
// stored and that the replay draws fingers instead of the mouse cursor.

import { expect, test, devices } from "@playwright/test";
import type { ReplayEvent, TouchPointsEvent } from "../../src/shared/protocol.ts";
import { signIn } from "./auth.ts";
import { startTarget, type Target } from "./target.ts";

let target: Target;

test.beforeAll(async () => {
  target = await startTarget();
});

test.afterAll(async () => {
  await target.stop();
});

test("touch sessions record every finger and replay them as circles", async ({ browser }) => {
  const phone = await browser.newContext({ ...devices["iPhone 13"] });
  const page = await phone.newPage();
  await page.goto(target.base + "/demo/index.html");
  await page.waitForTimeout(600);
  await page.locator("#add-lantern").tap();
  await page.waitForTimeout(300);

  // Two fingers move apart, as in a pinch, then lift.
  const cdp = await phone.newCDPSession(page);
  const fingers = (d: number) => [{ x: 150 - d, y: 400, id: 1 }, { x: 240 + d, y: 400, id: 2 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(0) });
  for (let d = 10; d <= 60; d += 10) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: fingers(d) });
    await page.waitForTimeout(30);
  }
  const pinchAt = Date.now();
  await page.waitForTimeout(60);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(400);
  await page.goto("about:blank");
  await page.waitForTimeout(1500);
  await phone.close();

  const viewer = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors: string[] = [];
  viewer.on("pageerror", (e) => errors.push(e.message));
  await signIn(viewer, target.base);
  const list = (await (await viewer.request.get(target.base + "/api/sessions")).json()).sessions;
  expect(list).toHaveLength(1);
  expect(list[0].device).toBe("mobile");
  expect(list[0].clicks).toBe(1);

  await viewer.goto(target.base + "/replay?id=" + list[0].id + "&autoplay=0");
  await viewer.waitForFunction(() => !!(window as any).replayer, null, { timeout: 30_000 });
  const events: ReplayEvent[] = await viewer.evaluate(() => (window as any).replayer.timeline.events);
  const touches = events.filter((e): e is TouchPointsEvent => e.k === "touch");
  // The tap (down, up) and the pinch (down, moves, up).
  expect(touches.length).toBeGreaterThanOrEqual(5);
  expect(Math.max(...touches.map((e) => e.p.length))).toBe(2);
  expect(touches[touches.length - 1].p).toEqual([]);
  const pinch = touches.filter((e) => e.p.length === 2);
  // The fingers move apart. (The phone also zooms the page during the pinch, which shifts the coordinates later on.)
  const spread = (e: TouchPointsEvent) => Math.abs(e.p[1][1] - e.p[0][1]);
  expect(Math.max(...pinch.map(spread))).toBeGreaterThan(spread(pinch[0]) + 20);
  expect(pinch.every((e) => e.p[0][0] === pinch[0].p[0][0] && e.p[1][0] === pinch[0].p[1][0])).toBe(true);
  // The mouse events a browser emulates after a tap are not recorded as cursor movement.
  expect(events.filter((e) => e.k === "move")).toEqual([]);

  // During the pinch: two circles, no cursor.
  const t0 = events[0].ts;
  await viewer.evaluate((t) => (window as any).replayer.seek(t), pinchAt - t0);
  await expect(viewer.locator(".ro-finger.ro-down")).toHaveCount(2);
  expect(await viewer.locator(".ro-cursor").evaluate((el) => (el as HTMLElement).style.opacity)).toBe("0");
  await viewer.screenshot({ path: "test-results/touch-replay.png" });
  // After the fingers lift, no circle stays.
  await viewer.evaluate((t) => (window as any).replayer.seek(t), touches[touches.length - 1].ts - t0 + 50);
  await expect(viewer.locator(".ro-finger.ro-down")).toHaveCount(0);
  expect(errors).toEqual([]);
});
