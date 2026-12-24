import assert from "node:assert/strict";
import { test } from "node:test";
import { guides, parseTag } from "../../src/dashboard/install.ts";
import { FAST_MS, SLOW_AFTER_MS, SLOW_MS, watchFirst } from "../../src/dashboard/watch.ts";

const TAG = '<script src="https://app.test/recorder.js" data-endpoint="https://app.test/api/ingest" data-project="ro_key-1" defer></script>';

test("the recorder tag is read back into its parts", () => {
  assert.deepEqual(parseTag(TAG), { src: "https://app.test/recorder.js", endpoint: "https://app.test/api/ingest", project: "ro_key-1" });
  assert.equal(parseTag(TAG.replace(' data-project="ro_key-1"', "")).project, null);
});

test("every platform's code carries the site's own address, endpoint and key", () => {
  for (const g of guides(TAG)) {
    for (const part of ["https://app.test/recorder.js", "https://app.test/api/ingest", "ro_key-1"]) assert.ok(g.code.includes(part), g.id + " has " + part);
    assert.ok(g.steps.length > 0, g.id);
  }
  // A self-hosted server has no project key, so no guide may mention one.
  for (const g of guides(TAG.replace(' data-project="ro_key-1"', ""))) assert.doesNotMatch(g.code, /project/i, g.id);
});

/** Stands in for document: visibility that tests flip. */
function fakePage() {
  const listeners = new Set<() => void>();
  return {
    visibilityState: "visible" as DocumentVisibilityState,
    addEventListener: (_: "visibilitychange", fn: () => void) => void listeners.add(fn),
    removeEventListener: (_: "visibilitychange", fn: () => void) => void listeners.delete(fn),
    set(v: DocumentVisibilityState) {
      this.visibilityState = v;
      for (const fn of [...listeners]) fn();
    },
    listeners,
  };
}
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

test("the check stops for good once a recording is there", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const page = fakePage();
  let calls = 0;
  const found: string[] = [];
  watchFirst({ page, check: async () => (++calls === 3 ? "s1" : null), found: (s) => found.push(s) });
  await settle();
  assert.equal(calls, 1);
  t.mock.timers.tick(FAST_MS);
  await settle();
  t.mock.timers.tick(FAST_MS);
  await settle();
  assert.deepEqual(found, ["s1"]);
  t.mock.timers.tick(SLOW_MS * 10);
  page.set("hidden");
  page.set("visible");
  await settle();
  assert.equal(calls, 3);
  assert.equal(page.listeners.size, 0);
});

test("a hidden tab sends nothing and checks at once when it is shown again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const page = fakePage();
  let calls = 0;
  const stop = watchFirst({ page, check: async () => (calls++, null), found: () => {} });
  await settle();
  page.set("hidden");
  t.mock.timers.tick(FAST_MS * 50);
  await settle();
  assert.equal(calls, 1);
  page.set("visible");
  await settle();
  assert.equal(calls, 2);
  stop();
  t.mock.timers.tick(FAST_MS * 50);
  await settle();
  assert.equal(calls, 2);
});

test("a long wait slows the check down, and a failed check is reported and retried", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const page = fakePage();
  let calls = 0;
  const waits: { error: string | null; slow: boolean }[] = [];
  const stop = watchFirst({
    page,
    check: async () => {
      if (++calls === 1) throw new Error("offline");
      return null;
    },
    found: () => {},
    waiting: (w) => waits.push(w),
  });
  await settle();
  assert.equal(waits[0].error, "offline");
  t.mock.timers.tick(FAST_MS);
  await settle();
  assert.deepEqual(waits[1], { error: null, slow: false, waited: FAST_MS });
  t.mock.timers.tick(SLOW_AFTER_MS);
  await settle();
  assert.equal(waits[2].slow, true);
  t.mock.timers.tick(FAST_MS);
  await settle();
  assert.equal(calls, 3);
  t.mock.timers.tick(SLOW_MS);
  await settle();
  assert.equal(calls, 4);
  stop();
});
