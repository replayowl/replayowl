// Data retention: deletes sessions whose last activity, or whose start, is older than a number of days.
// The policy for automatic cleanup comes from RETENTION_INACTIVE_DAYS and RETENTION_MAX_AGE_DAYS; the
// dashboard can also run a cleanup with any policy on demand.

import type { SessionStore } from "./store.ts";

export const DAY = 86_400_000;
/** Longest retention a policy accepts, about 100 years; larger values are almost certainly typos. */
const MAX_DAYS = 36_500;

export interface RetentionPolicy {
  /** Delete sessions with no activity for more than this many days. */
  inactiveDays?: number;
  /** Delete sessions that started more than this many days ago, active or not. */
  maxAgeDays?: number;
}

export interface RetentionCutoffs {
  /** Sessions that ended before this timestamp. */
  endedBefore?: number;
  /** Sessions that started before this timestamp. */
  startedBefore?: number;
}

/** A positive number of days, or undefined for empty input. Throws for anything else. */
export function parseDays(v: unknown, name: string): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const n = typeof v === "number" ? v : typeof v === "string" && /^\s*\d+(\.\d+)?\s*$/.test(v) ? Number(v) : NaN;
  if (!Number.isFinite(n) || n <= 0 || n > MAX_DAYS) throw new Error(name + " must be a number of days between 0 and " + MAX_DAYS + ".");
  return n;
}

/** The policy from RETENTION_INACTIVE_DAYS and RETENTION_MAX_AGE_DAYS, or null when neither is set. */
export function retentionFromEnv(env: Record<string, unknown>): RetentionPolicy | null {
  const policy: RetentionPolicy = {
    inactiveDays: parseDays(env.RETENTION_INACTIVE_DAYS, "RETENTION_INACTIVE_DAYS"),
    maxAgeDays: parseDays(env.RETENTION_MAX_AGE_DAYS, "RETENTION_MAX_AGE_DAYS"),
  };
  return isEmpty(policy) ? null : clean(policy);
}

export const isEmpty = (p: RetentionPolicy | null | undefined) => !p || (p.inactiveDays === undefined && p.maxAgeDays === undefined);

/** The policy without undefined fields, so it serializes the same way it compares. */
export function clean(p: RetentionPolicy): RetentionPolicy {
  const out: RetentionPolicy = {};
  if (p.inactiveDays !== undefined) out.inactiveDays = p.inactiveDays;
  if (p.maxAgeDays !== undefined) out.maxAgeDays = p.maxAgeDays;
  return out;
}

export function cutoffs(p: RetentionPolicy, now: number): RetentionCutoffs {
  const out: RetentionCutoffs = {};
  if (p.inactiveDays !== undefined) out.endedBefore = Math.floor(now - p.inactiveDays * DAY);
  if (p.maxAgeDays !== undefined) out.startedBefore = Math.floor(now - p.maxAgeDays * DAY);
  return out;
}

export interface RetentionRun {
  removed: number;
  /** Sessions left that match, because the run hit its limit or a deletion failed. */
  more: boolean;
}

/**
 * Removes up to `limit` matching sessions, oldest activity first. A session whose objects cannot be
 * deleted is already gone from the database, so it is logged and skipped rather than retried forever.
 */
export async function applyRetention(store: SessionStore, policy: RetentionPolicy, now: number, limit: number): Promise<RetentionRun> {
  if (isEmpty(policy)) return { removed: 0, more: false };
  const c = cutoffs(policy, now);
  const ids = await store.expired(c, limit + 1);
  let removed = 0;
  for (const id of ids.slice(0, limit)) {
    try {
      await store.remove(id);
      removed++;
    } catch (err) {
      console.error("retention: could not remove session " + id + ":", err);
    }
  }
  return { removed, more: ids.length > limit };
}
