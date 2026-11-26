// Simple in-memory cache for tool results. Process-lifetime only — cleared on
// server restart, which is fine for a single-instance hobby app. The point is
// to avoid re-fetching the same live data on every message within a session,
// not to be a durable store.

type Entry<T> = { value: T; expiresAt: number };

const store = new Map<string, Entry<unknown>>();

export const FIVE_MINUTES = 5 * 60 * 1000;
export const ONE_HOUR = 60 * 60 * 1000;

/**
 * Timestamp (ms) of the next upcoming Tuesday 00:00 UTC — WoW's weekly
 * reset/hotfix cadence. Used as the expiry for data that's essentially
 * static between patches (item/quest metadata, the raid tier list) instead
 * of an arbitrary rolling TTL.
 */
function nextTuesdayBoundary(): number {
  const now = new Date();
  const daysSinceTuesday = (now.getUTCDay() - 2 + 7) % 7; // Tuesday = 2
  const lastTuesday = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() - daysSinceTuesday
  );
  return lastTuesday + 7 * 24 * 60 * 60 * 1000;
}

/**
 * Memoize an async tool call. `ttl` is either a fixed duration in ms, or
 * "weekly" to expire at the next Tuesday reset regardless of when the entry
 * was written.
 */
export async function cached<T>(
  key: string,
  ttl: number | "weekly",
  fn: () => Promise<T>
): Promise<T> {
  const hit = store.get(key) as Entry<T> | undefined;
  if (hit && hit.expiresAt > Date.now()) {
    return hit.value;
  }

  const value = await fn();
  // Don't cache failures (404s, rate limits, outages) — the next ask should
  // retry rather than replay the error until the TTL runs out.
  const isError =
    typeof value === "object" && value !== null && "error" in (value as Record<string, unknown>);
  if (!isError) {
    const expiresAt = ttl === "weekly" ? nextTuesdayBoundary() : Date.now() + ttl;
    store.set(key, { value, expiresAt });
  }
  return value;
}

/** Drop a cached entry so the next call fetches fresh data. */
export function invalidate(key: string): void {
  store.delete(key);
}
