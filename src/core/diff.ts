import type { Video } from "../types";

export const SEEN_CAP = 200;

export interface DiffResult {
  /** First time we see this route: every current video was marked seen and nothing is posted. */
  seeded: boolean;
  /** Videos to deliver now, oldest first. */
  toPost: Video[];
  /** New videos dropped by the backlog guard (they are marked seen without posting). */
  skipped: Video[];
}

const ts = (v: Video) => Date.parse(v.published) || 0;

/**
 * Pure: decide what to post given the feed and the set of already-handled video ids.
 * `seen === null` means this route has never run before.
 */
export function diffFeed(feed: Video[], seen: string[] | null, maxPerRun: number): DiffResult {
  if (seen === null) return { seeded: true, toPost: [], skipped: [] };

  const seenSet = new Set(seen);
  const unique = new Map<string, Video>();
  for (const v of feed) if (!seenSet.has(v.id) && !unique.has(v.id)) unique.set(v.id, v);

  // Newest first, so the backlog guard keeps the most recent uploads.
  const fresh = [...unique.values()].sort((a, b) => ts(b) - ts(a));
  const keep = fresh.slice(0, maxPerRun);
  const skipped = fresh.slice(maxPerRun);

  // Post oldest first so channels read in publish order.
  return { seeded: false, toPost: keep.reverse(), skipped };
}

/** Add ids to the seen list, keeping only the most recent SEEN_CAP. */
export function mergeSeen(seen: string[], add: string[], cap = SEEN_CAP): string[] {
  const out = seen.filter((id) => !add.includes(id));
  out.push(...add);
  return out.slice(-cap);
}
