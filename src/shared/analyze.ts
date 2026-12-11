import type { ClickEvent, Device, ReplayEvent, SessionSummary } from "./protocol.ts";

/** Three or more clicks within this window and radius count as a rage click. */
const RAGE_WINDOW_MS = 1000;
const RAGE_RADIUS_PX = 32;
export const RAGE_MIN_CLICKS = 3;

/** Gaps without user activity longer than this are skippable during playback. */
export const IDLE_THRESHOLD_MS = 3000;

export const MAX_USER_ID = 128;
export const MAX_USERS_PER_SESSION = 5;

export function deviceOf(ua: string): Device {
  if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return "tablet";
  if (/Mobi|iPhone|iPod|Android|Windows Phone/i.test(ua)) return "mobile";
  return "desktop";
}

export function validUserId(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= MAX_USER_ID;
}

/** User ids named by identify and meta events, in order of first appearance. */
export function userIdsOf(events: ReplayEvent[]): string[] {
  const out: string[] = [];
  for (const e of events) {
    const uid = e.k === "identify" || e.k === "meta" ? e.uid : undefined;
    if (validUserId(uid) && !out.includes(uid)) out.push(uid);
  }
  return out;
}

const ACTIVITY_KINDS = new Set(["move", "touch", "click", "scroll", "input", "resize", "meta", "focus"]);

export function isUserActivity(ev: ReplayEvent): boolean {
  return ACTIVITY_KINDS.has(ev.k) && !("auto" in ev && ev.auto);
}

/** Returns the timestamps of clicks that complete a rage-click burst (one per burst). */
export function findRageClicks(events: ReplayEvent[]): ClickEvent[] {
  const clicks = events.filter((e): e is ClickEvent => e.k === "click");
  const out: ClickEvent[] = [];
  let i = 0;
  while (i < clicks.length) {
    let j = i + 1;
    while (
      j < clicks.length &&
      clicks[j].ts - clicks[j - 1].ts <= RAGE_WINDOW_MS / 2 &&
      clicks[j].ts - clicks[i].ts <= RAGE_WINDOW_MS * 2 &&
      Math.hypot(clicks[j].x - clicks[i].x, clicks[j].y - clicks[i].y) <= RAGE_RADIUS_PX
    ) {
      j++;
    }
    if (j - i >= RAGE_MIN_CLICKS) {
      out.push(clicks[i]);
      i = j;
    } else {
      i++;
    }
  }
  return out;
}

export interface Range {
  start: number;
  end: number;
}

/** Idle ranges in ms relative to `t0`; a short lead-in and tail are kept so motion does not start abruptly. */
export function findIdleRanges(events: ReplayEvent[], t0: number, end: number): Range[] {
  const ranges: Range[] = [];
  let last = t0;
  const consider = (ts: number) => {
    if (ts - last > IDLE_THRESHOLD_MS) ranges.push({ start: last - t0 + 500, end: ts - t0 - 500 });
    last = ts;
  };
  for (const ev of events) if (isUserActivity(ev)) consider(ev.ts);
  consider(t0 + end);
  return ranges;
}

export function summarize(id: string, events: ReplayEvent[]): SessionSummary {
  const sorted = [...events].sort((a, b) => a.ts - b.ts);
  const metas = sorted.filter((e) => e.k === "meta");
  const first = metas[0];
  const last = metas[metas.length - 1];
  const startedAt = sorted.length ? sorted[0].ts : 0;
  const endedAt = sorted.length ? sorted[sorted.length - 1].ts : 0;
  let clicks = 0;
  let errors = 0;
  let inputs = 0;
  for (const e of sorted) {
    if (e.k === "click") clicks++;
    else if (e.k === "log" && e.level === "error") errors++;
    else if (e.k === "input") inputs++;
  }
  return {
    id,
    startedAt,
    endedAt,
    duration: endedAt - startedAt,
    firstUrl: first ? first.url : "",
    lastUrl: last ? last.url : "",
    pages: metas.length,
    ua: first ? first.ua : "",
    device: deviceOf(first ? first.ua : ""),
    w: first ? first.w : 0,
    h: first ? first.h : 0,
    events: sorted.length,
    clicks,
    rageClicks: findRageClicks(sorted).length,
    errors,
    inputs,
    userIds: userIdsOf(sorted).slice(0, MAX_USERS_PER_SESSION),
  };
}

export interface PageView {
  view: string;
  ts: number;
  url: string;
  ua: string;
  w: number;
  h: number;
}

/** An address change inside a page view (single-page app navigation). */
export interface Navigation {
  ts: number;
  url: string;
}

export type IssueKind = "error" | "rage";

/** One occurrence of a problem, found in an uploaded batch. Occurrences with the same fingerprint are one issue. */
export interface IssueSignal {
  kind: IssueKind;
  fingerprint: string;
  title: string;
  /** Path of the page it happened on, see pagePath(). Empty when the page is not known. */
  path: string;
  ts: number;
}

export const FINGERPRINT_RE = /^[a-z]_[0-9a-f]{16}$/;
const MAX_TITLE = 200;

/** Path and, for hash-routed apps ("#/cart"), the route of a page address; no query string. */
export function pagePath(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname + (/^#!?\//.test(u.hash) ? u.hash.replace(/\?.*$/, "") : "");
  } catch {
    return "";
  }
}

/** Two 32-bit FNV-1a hashes with different seeds, as 16 hex digits. Not cryptographic; it only groups. */
function hash64(s: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000193) ^ (b >>> 15);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

/**
 * The stable part of an error message: what differs between occurrences of one bug (numbers, ids,
 * hashes, query strings) is replaced, so "Item 17 not found" and "Item 42 not found" group together.
 */
export function normalizeMessage(msg: string): string {
  return msg
    .replace(/^Uncaught (?:\(in promise\) )?/, "")
    .replace(/(https?:\/\/[^\s?#"')]+)[?#][^\s"')]*/g, "$1")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8,}\b/gi, "<hex>")
    .replace(/\d+(?:\.\d+)?/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TITLE);
}

/**
 * File name and function of the first stack frame, in Chrome ("at fn (url:1:2)") or Firefox and Safari
 * ("fn@url:1:2") format. Build hashes in file names ("index-B3x9Qa1z.js") are dropped so a deploy does
 * not split an issue.
 */
export function topFrame(stack: string | undefined): string {
  if (!stack) return "";
  for (const line of stack.split("\n")) {
    const m = /^\s*at (?:(.+?) \()?(.+?)(?::\d+){1,2}\)?\s*$/.exec(line) || /^\s*([^@\s]*)@(.+?)(?::\d+){1,2}\s*$/.exec(line);
    if (!m) continue;
    const file = m[2].replace(/[?#].*$/, "").split("/").pop() || "";
    const name = file.split(/([-.])/).map((t) => (t.length >= 6 && /\d/.test(t) && /[a-z]/i.test(t) ? "*" : t)).join("");
    return name + ":" + (m[1] || "");
  }
  return "";
}

/** Problems in one batch: errors (console.error, uncaught errors, rejections) and rage-click bursts. */
function issueSignals(events: ReplayEvent[], clicks: ClickEvent[], rage: ClickEvent[], startUrl: string): IssueSignal[] {
  const out: IssueSignal[] = [];
  const bursts = new Set(rage);
  let path = pagePath(startUrl);
  // Bursts that began in the previous batch are reported with this batch's first page.
  for (const c of rage) if (!events.includes(c)) out.push(rageSignal(c, clicks, path));
  for (const e of events) {
    if (e.k === "meta" || e.k === "nav") path = pagePath(e.url);
    else if (e.k === "log" && e.level === "error" && typeof e.msg === "string") {
      const title = e.msg.replace(/^Uncaught (?:\(in promise\) )?/, "").split("\n")[0].trim().slice(0, MAX_TITLE) || "Error";
      out.push({ kind: "error", fingerprint: "e_" + hash64(normalizeMessage(e.msg) + "\n" + topFrame(e.stack)), title, path, ts: e.ts });
    } else if (e.k === "click" && bursts.has(e)) out.push(rageSignal(e, clicks, path));
  }
  return out;
}

function rageSignal(first: ClickEvent, clicks: ClickEvent[], path: string): IssueSignal {
  // The burst's own clicks follow its first one; any of them may carry the label.
  const i = clicks.indexOf(first);
  const label = first.label || clicks.slice(i + 1, i + RAGE_MIN_CLICKS).find((c) => c.label)?.label || "";
  return {
    kind: "rage",
    fingerprint: "r_" + hash64(path + "\n" + label),
    title: label ? "Rage clicks on “" + label.slice(0, MAX_TITLE - 20) + "”" : "Rage clicks",
    path,
    ts: first.ts,
  };
}

/** What the next batch of a page view needs from this one: the last clicks and the current address. */
export interface BatchTail {
  clicks: ClickEvent[];
  url: string;
}

/** Reads a stored tail; older versions stored only the click list. */
export function parseTail(raw: string | undefined): BatchTail {
  try {
    const v = JSON.parse(raw || "[]");
    if (Array.isArray(v)) return { clicks: v, url: "" };
    return { clicks: Array.isArray(v && v.c) ? v.c : [], url: typeof (v && v.u) === "string" ? v.u : "" };
  } catch {
    return { clicks: [], url: "" };
  }
}

export const serializeTail = (t: BatchTail) => JSON.stringify({ c: t.clicks, u: t.url });

/** What one uploaded batch adds to its session. */
export interface BatchDelta {
  startedAt: number;
  endedAt: number;
  events: number;
  clicks: number;
  inputs: number;
  errors: number;
  rageClicks: number;
  pages: PageView[];
  navs: Navigation[];
  userIds: string[];
  issues: IssueSignal[];
  /** Stored with the batch for the next batch of the page view. */
  tail: BatchTail;
}

/** Counts one batch. `prev` is the tail stored with the previous batch of the same page view. */
export function batchDelta(events: ReplayEvent[], prev: BatchTail = { clicks: [], url: "" }): BatchDelta {
  const d: BatchDelta = {
    startedAt: 0, endedAt: 0, events: events.length, clicks: 0, inputs: 0, errors: 0, rageClicks: 0, pages: [], navs: [], userIds: userIdsOf(events), issues: [],
    tail: { clicks: [], url: prev.url },
  };
  let urlTs = -Infinity;
  for (const e of events) {
    if (!d.startedAt || e.ts < d.startedAt) d.startedAt = e.ts;
    if (e.ts > d.endedAt) d.endedAt = e.ts;
    if (e.k === "meta") d.pages.push({ view: e.view, ts: e.ts, url: e.url, ua: e.ua, w: e.w, h: e.h });
    else if (e.k === "nav") d.navs.push({ ts: e.ts, url: e.url });
    else if (e.k === "click") d.clicks++;
    else if (e.k === "input") d.inputs++;
    else if (e.k === "log" && e.level === "error") d.errors++;
    if ((e.k === "meta" || e.k === "nav") && e.ts >= urlTs) {
      urlTs = e.ts;
      d.tail.url = e.url;
    }
  }
  const clicks = [...prev.clicks, ...events.filter((e): e is ClickEvent => e.k === "click")].sort((a, b) => a.ts - b.ts);
  // A burst that started in the previous batch and continues here is still one burst.
  const before = new Set(findRageClicks(prev.clicks).map((c) => c.ts + ":" + c.x + ":" + c.y));
  const rage = findRageClicks(clicks).filter((c) => !before.has(c.ts + ":" + c.x + ":" + c.y));
  d.rageClicks = rage.length;
  d.issues = issueSignals(events, clicks, rage, prev.url);
  d.tail.clicks = clicks.slice(-RAGE_MIN_CLICKS).map((c) => ({ k: "click", ts: c.ts, x: c.x, y: c.y, id: null, ...(c.label ? { label: c.label } : {}) }));
  return d;
}
