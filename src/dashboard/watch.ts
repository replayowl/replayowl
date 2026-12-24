// Waits for the first recording of an empty project: one small request every few seconds while the tab
// is visible, none while it is hidden, and none after the first recording was found.

export const FAST_MS = 5000;
export const SLOW_MS = 30_000;
/** A tab left open this long checks at the slow pace. */
export const SLOW_AFTER_MS = 10 * 60_000;

export interface Waiting {
  /** Why the last check failed, or null. */
  error: string | null;
  slow: boolean;
  /** Milliseconds since the wait began. */
  waited: number;
}

type Page = Pick<Document, "visibilityState"> & {
  addEventListener(type: "visibilitychange", fn: () => void): void;
  removeEventListener(type: "visibilitychange", fn: () => void): void;
};

export interface WatchOptions<T> {
  page: Page;
  /** Null while there is nothing yet. */
  check(): Promise<T | null>;
  found(value: T): void;
  /** Called after every check that found nothing or failed. */
  waiting?(w: Waiting): void;
}

/** Starts checking; the returned function stops it. */
export function watchFirst<T>(o: WatchOptions<T>): () => void {
  const began = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  let stopped = false;

  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    o.page.removeEventListener("visibilitychange", onVisibility);
  };
  const tick = async () => {
    clearTimeout(timer);
    if (stopped || busy || o.page.visibilityState !== "visible") return;
    busy = true;
    let value: T | null = null;
    let error: string | null = null;
    try {
      value = await o.check();
    } catch (err) {
      error = (err as Error).message;
    }
    busy = false;
    if (stopped) return;
    if (value !== null) {
      stop();
      o.found(value);
      return;
    }
    const waited = Date.now() - began;
    const slow = waited >= SLOW_AFTER_MS;
    o.waiting?.({ error, slow, waited });
    // Hidden meanwhile: the visibility listener starts it again.
    if (o.page.visibilityState === "visible") timer = setTimeout(() => void tick(), slow ? SLOW_MS : FAST_MS);
  };
  const onVisibility = () => {
    if (o.page.visibilityState === "visible") void tick();
    else clearTimeout(timer);
  };
  o.page.addEventListener("visibilitychange", onVisibility);
  void tick();
  return stop;
}
