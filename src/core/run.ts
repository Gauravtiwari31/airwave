import { getCaption } from "../ai/caption";
import { isConfigured, loadDestinations, loadRoutes, maxPostsPerRun } from "../config";
import { deliver } from "../dest";
import type { Announcement, DestinationConfig, Env, Route, Video } from "../types";
import { fetchFeed } from "../youtube/feed";
import { resolveChannel } from "../youtube/resolve";
import { isShort } from "../youtube/shorts";
import { diffFeed, mergeSeen } from "./diff";
import { State, type RunLog } from "./state";

export interface RunSummary extends RunLog {
  locked?: boolean;
  log: string[];
}

export async function buildAnnouncement(video: Video, route: Route, env: Env, log?: (m: string) => void): Promise<Announcement> {
  const short = await isShort(video, env.AIRWAVE);
  const caption = await getCaption(video, short, env, { kv: env.AIRWAVE, log });
  return { video, isShort: short, caption, template: route.template ?? "default" };
}

/** One full check: every route → feed → diff → deliver → record. */
export async function runOnce(env: Env, trigger: "cron" | "manual"): Promise<RunSummary> {
  const started = Date.now();
  const state = new State(env.AIRWAVE);
  const summary: RunSummary = {
    at: new Date(started).toISOString(),
    trigger,
    ms: 0,
    posted: 0,
    failed: 0,
    seeded: [],
    skipped: 0,
    errors: [],
    log: [],
  };
  const log = (m: string) => summary.log.push(m);

  if (!(await state.acquireLock())) {
    log("Another run is in progress; skipping.");
    return { ...summary, locked: true };
  }

  try {
    const routes = loadRoutes(env);
    const dests = new Map(loadDestinations(env).map((d) => [d.id, d]));
    const limit = maxPostsPerRun(env);

    for (const route of routes) {
      try {
        await runRoute(route, dests, limit, env, state, summary, log);
      } catch (err) {
        const msg = `${route.name}: ${(err as Error).message}`;
        summary.errors.push(msg);
        log(msg);
      }
    }
  } catch (err) {
    summary.errors.push((err as Error).message);
    log((err as Error).message);
  }

  summary.ms = Date.now() - started;
  const { log: _l, locked: _k, ...record } = summary;
  await state.logRun(record);
  return summary;
}

async function runRoute(
  route: Route,
  dests: Map<string, DestinationConfig>,
  limit: number,
  env: Env,
  state: State,
  summary: RunSummary,
  log: (m: string) => void,
) {
  const channelId = await resolveChannel(route.channel, env.AIRWAVE);
  const { videos } = await fetchFeed(channelId);
  const seen = await state.getSeen(route.name);
  const diff = diffFeed(videos, seen, limit);

  if (diff.seeded) {
    // First run: remember what's already there, post nothing.
    await state.putSeen(route.name, mergeSeen([], videos.map((v) => v.id).reverse()));
    summary.seeded.push(route.name);
    log(`${route.name}: first run, marked ${videos.length} existing videos as seen`);
    return;
  }

  const done: string[] = diff.skipped.map((v) => v.id);
  if (diff.skipped.length) {
    summary.skipped += diff.skipped.length;
    log(`${route.name}: backlog guard skipped ${diff.skipped.length} older videos`);
  }

  for (const video of diff.toPost) {
    let finished = true;
    let announcement: Announcement | null = null;

    for (const destId of route.destinations) {
      const dest = dests.get(destId);
      if (!dest) {
        log(`${route.name}: unknown destination "${destId}"`);
        continue;
      }
      if (!isConfigured(dest, env)) {
        log(`${route.name}: ${destId} has no secrets set; skipped`);
        continue;
      }
      if ((await state.isSent(video.id, destId)) || (await state.isDead(video.id, destId))) continue;

      announcement ??= await buildAnnouncement(video, route, env, log);
      const result = await deliver(dest, announcement, env);
      if (result.ok) {
        await state.markSent({
          at: new Date().toISOString(),
          route: route.name,
          dest: destId,
          videoId: video.id,
          title: video.title,
          url: video.url,
          isShort: announcement.isShort,
          captionSource: announcement.caption.source,
          messageId: result.messageId,
        });
        summary.posted++;
        log(`${route.name}: posted "${video.title}" to ${destId}`);
      } else {
        summary.failed++;
        const { dead, attempts } = await state.recordFailure({
          at: new Date().toISOString(),
          route: route.name,
          dest: destId,
          videoId: video.id,
          title: video.title,
          error: result.error ?? "unknown error",
        });
        log(`${route.name}: ${destId} failed for ${video.id} (attempt ${attempts}): ${result.error}`);
        if (!dead) finished = false; // leave unseen so the next run retries only this destination
      }
    }

    if (finished) done.push(video.id);
  }

  if (done.length) await state.putSeen(route.name, mergeSeen(seen ?? [], done));
}
