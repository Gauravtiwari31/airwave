/**
 * KV layout
 *   seen:<route>            JSON string[]  video ids already handled for this route (cap 200)
 *   sent:<videoId>:<dest>   JSON PostLog   delivered (2xx). Checked before every send.
 *   tries:<videoId>:<dest>  number         failed attempts so far
 *   dead:<videoId>:<dest>   JSON           gave up after MAX_ATTEMPTS
 *   ai:<videoId>            JSON Caption   cached copy so retries and destinations match
 *   short:<videoId>         "1" | "0"      Shorts detection cache
 *   handle:<@handle>        channel id
 *   lock:run                ISO time       best-effort run lock (TTL)
 *   log:runs | log:posts | log:dead        recent history for the status page
 *
 * Writes are kept low on purpose: the Workers KV free tier allows 1,000 writes a day,
 * and a quiet 5-minute cron run costs 2 (lock + run log).
 */

export const MAX_ATTEMPTS = 5;
const DAY = 60 * 60 * 24;
const LOCK_TTL = 60; // seconds; the KV minimum
const LOCK_HOLD_MS = 30_000; // a run takes a few seconds; after this the lock is treated as stale
const LOG_CAP = 40;

export interface RunLog {
  at: string;
  trigger: "cron" | "manual";
  ms: number;
  posted: number;
  failed: number;
  seeded: string[];
  skipped: number;
  errors: string[];
  /** How many quiet runs this entry stands for (consecutive quiet runs are collapsed). */
  quiet?: number;
  until?: string;
}

export interface PostLog {
  at: string;
  route: string;
  dest: string;
  videoId: string;
  title: string;
  url: string;
  isShort: boolean;
  captionSource: "ai" | "fallback";
  messageId?: string;
}

export interface DeadLog {
  at: string;
  route: string;
  dest: string;
  videoId: string;
  title: string;
  error: string;
}

export class State {
  constructor(private kv: KVNamespace) {}

  async getSeen(route: string): Promise<string[] | null> {
    return this.kv.get<string[]>(`seen:${route}`, "json");
  }
  async putSeen(route: string, ids: string[]): Promise<void> {
    await this.kv.put(`seen:${route}`, JSON.stringify(ids));
  }

  async isSent(videoId: string, dest: string): Promise<boolean> {
    return (await this.kv.get(`sent:${videoId}:${dest}`)) !== null;
  }
  async markSent(log: PostLog): Promise<void> {
    await this.kv.put(`sent:${log.videoId}:${log.dest}`, JSON.stringify(log), { expirationTtl: 90 * DAY });
    await this.pushLog("log:posts", log);
  }

  async isDead(videoId: string, dest: string): Promise<boolean> {
    return (await this.kv.get(`dead:${videoId}:${dest}`)) !== null;
  }

  /** Record a failure. Returns true when the delivery has now been given up on. */
  async recordFailure(entry: DeadLog): Promise<{ dead: boolean; attempts: number }> {
    const key = `tries:${entry.videoId}:${entry.dest}`;
    const attempts = Number((await this.kv.get(key)) ?? 0) + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await this.kv.put(`dead:${entry.videoId}:${entry.dest}`, JSON.stringify(entry), { expirationTtl: 90 * DAY });
      await this.pushLog("log:dead", { ...entry, error: `${entry.error} (after ${attempts} attempts)` });
      return { dead: true, attempts };
    }
    await this.kv.put(key, String(attempts), { expirationTtl: 7 * DAY });
    return { dead: false, attempts };
  }

  /** Best-effort lock. KV is eventually consistent, so this narrows races, it doesn't remove them. */
  async acquireLock(): Promise<boolean> {
    const held = await this.kv.get("lock:run");
    if (held && Date.now() - Date.parse(held) < LOCK_HOLD_MS) return false;
    await this.kv.put("lock:run", new Date().toISOString(), { expirationTtl: LOCK_TTL });
    return true;
  }

  async logRun(run: RunLog): Promise<void> {
    const runs = (await this.kv.get<RunLog[]>("log:runs", "json")) ?? [];
    const isQuiet = (r: RunLog) =>
      r.posted === 0 && r.failed === 0 && r.seeded.length === 0 && r.skipped === 0 && r.errors.length === 0;
    const last = runs[0];
    if (last && isQuiet(last) && isQuiet(run) && last.trigger === run.trigger) {
      // Collapse consecutive quiet runs into one line: "12 quiet checks".
      runs[0] = { ...last, quiet: (last.quiet ?? 1) + 1, until: run.at, ms: run.ms };
    } else {
      runs.unshift(run);
    }
    await this.kv.put("log:runs", JSON.stringify(runs.slice(0, LOG_CAP)));
  }

  async getLogs() {
    const [runs, posts, dead] = await Promise.all([
      this.kv.get<RunLog[]>("log:runs", "json"),
      this.kv.get<PostLog[]>("log:posts", "json"),
      this.kv.get<DeadLog[]>("log:dead", "json"),
    ]);
    return { runs: runs ?? [], posts: posts ?? [], dead: dead ?? [] };
  }

  private async pushLog<T>(key: string, entry: T): Promise<void> {
    const list = (await this.kv.get<T[]>(key, "json")) ?? [];
    list.unshift(entry);
    await this.kv.put(key, JSON.stringify(list.slice(0, LOG_CAP)));
  }
}
