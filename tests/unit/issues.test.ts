import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createApp, issuesRequest, postIssueWebhooks, signBody, type IssueWebhook } from "../../src/server/app.ts";
import { SQLITE, withSchema, type Db, type Param } from "../../src/server/db.ts";
import { FsStorage } from "../../src/server/fs-storage.ts";
import { PgDb } from "../../src/server/pg.ts";
import { SessionStore, gzip } from "../../src/server/store.ts";
import { batchDelta, normalizeMessage, pagePath, parseTail, topFrame } from "../../src/shared/analyze.ts";
import type { IngestBatch, ReplayEvent } from "../../src/shared/protocol.ts";
import { freshDatabase } from "../pg.ts";

const ev = (ts: number, body: Record<string, unknown>) => ({ ts, ...body }) as unknown as ReplayEvent;
const meta = (ts: number, url: string, view: string) => ev(ts, { k: "meta", url, title: "", w: 800, h: 600, ua: "UA", view });
const click = (ts: number, x: number, label?: string) => ev(ts, { k: "click", x, y: 5, id: 1, ...(label ? { label } : {}) });
const error = (ts: number, msg: string, stack?: string) => ev(ts, { k: "log", level: "error", msg, ...(stack ? { stack } : {}) });
const nav = (ts: number, url: string) => ev(ts, { k: "nav", url, title: "" });
const batch = (sid: string, view: string, seq: number, events: ReplayEvent[]): IngestBatch => ({ v: 1, sid, view, seq, events });

const CHROME_STACK = "TypeError: Cannot read properties of undefined (reading 'price')\n    at renderCart (https://shop.test/assets/index-B3x9Qa1z.js:12:345)\n    at main (https://shop.test/assets/index-B3x9Qa1z.js:1:1)";

test("error messages lose what differs between occurrences", () => {
  assert.equal(normalizeMessage("Uncaught Error: Item 17 not found"), normalizeMessage("Error: Item 42 not found"));
  assert.equal(normalizeMessage("Failed to fetch https://api.test/cart?id=9&t=1700000000"), "Failed to fetch https://api.test/cart");
  assert.equal(normalizeMessage("Order 3f2a9c1b4d5e6f70 failed"), "Order <hex> failed");
  assert.equal(normalizeMessage("No user 123e4567-e89b-12d3-a456-426614174000"), "No user <id>");
  assert.notEqual(normalizeMessage("Error: cart is empty"), normalizeMessage("Error: cart is full"));
});

test("the top stack frame ignores build hashes and reads both stack formats", () => {
  assert.equal(topFrame(CHROME_STACK), "index-*.js:renderCart");
  assert.equal(topFrame(CHROME_STACK.replace(/B3x9Qa1z/g, "Zz81kLm0")), "index-*.js:renderCart");
  assert.equal(topFrame("renderCart@https://shop.test/app.js?v=3:12:4\nmain@https://shop.test/app.js:1:1"), "app.js:renderCart");
  assert.equal(topFrame("    at https://shop.test/app.js:3:9"), "app.js:");
  assert.equal(topFrame(undefined), "");
});

test("page paths keep hash routes but no query", () => {
  assert.equal(pagePath("https://shop.test/checkout?step=2#top"), "/checkout");
  assert.equal(pagePath("https://shop.test/app/#/cart?x=1"), "/app/#/cart");
  assert.equal(pagePath("not a url"), "");
});

test("batch delta finds errors and rage clicks with the page they happened on", () => {
  const d = batchDelta([
    meta(1000, "https://shop.test/cart", "v1"),
    error(1100, "Uncaught TypeError: x is 3", CHROME_STACK),
    nav(1200, "https://shop.test/checkout?step=1"),
    click(1300, 5), click(1400, 5, "Pay"), click(1500, 6),
    error(1600, "TypeError: x is 4", CHROME_STACK),
  ]);
  assert.deepEqual(d.navs, [{ ts: 1200, url: "https://shop.test/checkout?step=1" }]);
  assert.equal(d.tail.url, "https://shop.test/checkout?step=1");
  assert.deepEqual(d.issues.map((i) => [i.kind, i.path, i.ts]), [["error", "/cart", 1100], ["rage", "/checkout", 1300], ["error", "/checkout", 1600]]);
  assert.equal(d.issues[0].fingerprint, d.issues[2].fingerprint);
  assert.match(d.issues[0].fingerprint, /^e_[0-9a-f]{16}$/);
  assert.equal(d.issues[0].title, "TypeError: x is 3");
  assert.equal(d.issues[1].title, "Rage clicks on “Pay”");
  // The tail keeps labels and the address, so a burst continued in the next batch is the same issue and counted once.
  const tail = parseTail(JSON.stringify({ c: d.tail.clicks, u: d.tail.url }));
  assert.equal(tail.clicks[1].label, "Pay");
  const next = batchDelta([click(1600, 6), error(1700, "boom")], tail);
  assert.equal(next.rageClicks, 0);
  assert.deepEqual(next.issues.map((i) => [i.kind, i.path]), [["error", "/checkout"]]);
  // A burst that starts at the end of one batch and completes in the next is reported by the next.
  const a = batchDelta([meta(0, "https://shop.test/", "v2"), click(100, 5, "Buy"), click(200, 5)]);
  const b = batchDelta([click(300, 5)], a.tail);
  assert.equal(b.rageClicks, 1);
  assert.deepEqual(b.issues.map((i) => [i.kind, i.title, i.path, i.ts]), [["rage", "Rage clicks on “Buy”", "/", 100]]);
  // Tails stored by earlier versions were a bare click list.
  assert.deepEqual(parseTail("[]"), { clicks: [], url: "" });
});

function sqlite(lite: DatabaseSync): Db {
  return {
    dialect: SQLITE,
    all: async <T>(q: string, p: Param[] = []) => lite.prepare(q).all(...p).map((r) => ({ ...r })) as T[],
    run: async (q, p = []) => void lite.prepare(q).run(...p),
    batch: async (statements) => {
      lite.exec("BEGIN");
      try {
        for (const s of statements) lite.prepare(s.sql).run(...(s.params || []));
        lite.exec("COMMIT");
      } catch (err) {
        lite.exec("ROLLBACK");
        throw err;
      }
    },
    isUniqueViolation: (err) => /UNIQUE constraint failed/.test(String(err)),
  };
}

async function issueStoreChecks(db: Db, concurrent: boolean) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ro-issues-"));
  try {
    const store = new SessionStore(new FsStorage(dir), db);
    const now = Date.now();
    const fail = (ts: number, n: number) => error(ts, "Error: item " + n + " missing", CHROME_STACK);

    const r1 = await store.ingest(batch("sessionI1", "viewI0001", 0, [meta(now, "https://shop.test/cart", "viewI0001"), fail(now + 10, 1), fail(now + 20, 2)]));
    assert.deepEqual(r1.newIssues.map((i) => [i.kind, i.path, i.sessions, i.occurrences, i.sessionId]), [["error", "/cart", 1, 2, "sessionI1"]]);
    const fp = r1.newIssues[0].fingerprint;

    // A retried batch counts nothing twice and reports nothing new.
    const again = batch("sessionI1", "viewI0001", 1, [fail(now + 30, 3)]);
    const retries = concurrent ? await Promise.all([store.ingest(again, await gzip(JSON.stringify(again))), store.ingest(again)]) : [await store.ingest(again), await store.ingest(again)];
    assert.deepEqual(retries.flatMap((r) => r.newIssues), []);

    // A second page view of the same session and a second session.
    const others = [
      store.ingest(batch("sessionI1", "viewI0002", 0, [meta(now + 40, "https://shop.test/pay", "viewI0002"), fail(now + 50, 4)])),
      store.ingest(batch("sessionI2", "viewI0003", 0, [meta(now + 60, "https://shop.test/pay", "viewI0003"), fail(now + 70, 5), click(now + 80, 9, "Pay"), click(now + 90, 9), click(now + 95, 9)])),
    ];
    const results = concurrent ? await Promise.all(others) : [await others[0], await others[1]];
    assert.deepEqual(results.flatMap((r) => r.newIssues.map((i) => i.kind)), ["rage"]);

    const issue = (await store.issue(fp))!;
    assert.equal(issue.sessions, 2);
    assert.equal(issue.occurrences, 5);
    assert.equal(issue.firstSeen, now + 10);
    assert.equal(issue.lastSeen, now + 70);
    assert.equal(issue.path, "/cart");

    const list = await store.issues({ since: now - 1000 });
    assert.deepEqual(list.map((i) => [i.kind, i.recentSessions]), [["error", 2], ["rage", 1]]);
    assert.deepEqual((await store.issues({ since: now - 1000, kind: "rage" })).map((i) => i.title), ["Rage clicks on “Pay”"]);
    assert.deepEqual(await store.issues({ since: now + 100_000 }), []);

    const page1 = await store.issueSessions(fp, { limit: 1 });
    assert.deepEqual(page1.sessions.map((o) => [o.session.id, o.ts, o.path, o.occurrences]), [["sessionI2", now + 70, "/pay", 1]]);
    const [ts, id] = page1.next!.split(".");
    const page2 = await store.issueSessions(fp, { limit: 1, cursor: { startedAt: Number(ts), id } });
    assert.deepEqual(page2.sessions.map((o) => [o.session.id, o.ts, o.path, o.occurrences]), [["sessionI1", now + 10, "/cart", 4]]);
    assert.equal(page2.next, null);

    assert.deepEqual((await store.search({ limit: 30, issue: fp })).sessions.map((s) => s.id).sort(), ["sessionI1", "sessionI2"]);

    // Deleting a session removes its occurrences; the issue keeps its totals.
    await store.remove("sessionI2");
    assert.deepEqual((await store.issueSessions(fp, { limit: 10 })).sessions.map((o) => o.session.id), ["sessionI1"]);
    assert.equal((await store.issue(fp))!.sessions, 2);

    // Single-page app navigations are pages: searchable, counted, and the last address.
    await store.ingest(batch("sessionI3", "viewI0004", 0, [meta(now + 200, "https://shop.test/", "viewI0004"), nav(now + 300, "https://shop.test/#/account"), nav(now + 400, "https://shop.test/orders")]));
    const s3 = (await store.summary("sessionI3"))!;
    assert.equal(s3.pages, 3);
    assert.equal(s3.firstUrl, "https://shop.test/");
    assert.equal(s3.lastUrl, "https://shop.test/orders");
    assert.deepEqual((await store.search({ limit: 30, url: { host: null, path: "/orders", mode: "exact" } })).sessions.map((s) => s.id), ["sessionI3"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("issues on sqlite", async () => {
  const lite = new DatabaseSync(":memory:");
  try {
    await issueStoreChecks(withSchema(sqlite(lite)), false);
  } finally {
    lite.close();
  }
});

test("issues on postgres", async () => {
  const fresh = await freshDatabase();
  const db = PgDb.pool(fresh.url);
  try {
    await issueStoreChecks(withSchema(db), true);
  } finally {
    await db.close();
    await fresh.drop();
  }
});

test("issues api and webhook", async () => {
  const lite = new DatabaseSync(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ro-issues-"));
  try {
    const db = withSchema(sqlite(lite));
    const posts: { url: string; body: string; sig: string | null }[] = [];
    const stub = (async (url: string, init: RequestInit) => {
      posts.push({ url, body: String(init.body), sig: new Headers(init.headers).get("x-replayowl-signature") });
      return new Response(null, { status: posts.length === 1 ? 500 : 204 });
    }) as unknown as typeof fetch;
    const waits: Promise<unknown>[] = [];
    const app = createApp({ storage: new FsStorage(dir), db, asset: async () => new Response("x"), webhook: { url: "https://hooks.test/in", secret: "s3cret" }, fetch: stub, publicUrl: "https://replay.test/" });
    const upload = (b: IngestBatch) => app(new Request("http://local.test/api/ingest", { method: "POST", body: JSON.stringify(b) }), { waitUntil: (p) => waits.push(p) });
    const now = Date.now();
    assert.equal((await upload(batch("sessionW1", "viewW0001", 0, [meta(now, "https://shop.test/cart", "viewW0001"), error(now + 5, "Error: boom")]))).status, 204);
    assert.equal((await upload(batch("sessionW1", "viewW0001", 1, [error(now + 9, "Error: boom")]))).status, 204);
    await Promise.all(waits);
    // Retried once after the 500, and sent for the first occurrence only.
    assert.equal(posts.length, 2);
    assert.equal(posts[0].body, posts[1].body);
    const body = JSON.parse(posts[0].body) as IssueWebhook;
    assert.equal(body.type, "issue.new");
    assert.equal(body.issue.title, "Error: boom");
    assert.equal(body.issue.path, "/cart");
    assert.equal(body.session.id, "sessionW1");
    assert.equal(body.session.replay, "https://replay.test/replay?id=sessionW1&at=" + (now + 5));
    assert.equal(body.issue.url, "https://replay.test/issues?fp=" + body.issue.fingerprint);
    assert.equal(posts[0].sig, await signBody("s3cret", posts[0].body));

    // Signed out, the API refuses; the exported handler serves a store directly.
    assert.equal((await app(new Request("http://local.test/api/issues"))).status, 401);
    const store = new SessionStore(new FsStorage(dir), db);
    const get = (rest: string, q = "") => issuesRequest(new Request("http://local.test/x" + q), new URL("http://local.test/x" + q), rest, store);
    const list = await (await get("", "?days=1")).json();
    assert.deepEqual(list.issues.map((i: { title: string; recentSessions: number }) => [i.title, i.recentSessions]), [["Error: boom", 1]]);
    const status = (rest: string, q = "") => get(rest, q).then((r) => r.status, (err) => err.status);
    assert.equal(await status("", "?days=0"), 400);
    assert.equal(await status("", "?kind=warn"), 400);
    assert.equal(await status("/" + body.issue.fingerprint), 200);
    assert.equal((await (await get("/" + body.issue.fingerprint + "/sessions")).json()).sessions[0].session.id, "sessionW1");
    assert.equal(await status("/e_0000000000000000"), 404);
    assert.equal(await status("/nope"), 404);

    // Without new issues nothing is posted.
    await postIssueWebhooks({ url: "https://hooks.test/in" }, "https://replay.test", { newIssues: [] }, stub);
    assert.equal(posts.length, 2);
  } finally {
    lite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
