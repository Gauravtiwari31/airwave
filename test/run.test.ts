import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runOnce } from "../src/core/run";
import type { Env } from "../src/types";
import { memoryKV } from "./helpers/kv";

const baseXml = readFileSync(new URL("./fixtures/feed.xml", import.meta.url), "utf8");
const CHANNEL = "UC3bB9vtkGSghYq0Vu-9GPew";

const entry = (id: string, title: string, published: string) => `
 <entry>
  <id>yt:video:${id}</id><yt:videoId>${id}</yt:videoId><yt:channelId>${CHANNEL}</yt:channelId>
  <title>${title}</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=${id}"/>
  <author><name>KahaniVerse</name></author>
  <published>${published}</published><updated>${published}</updated>
  <media:group><media:title>${title}</media:title>
   <media:thumbnail url="https://i2.ytimg.com/vi/${id}/hqdefault.jpg" width="480" height="360"/>
   <media:description>Brand new upload.</media:description></media:group>
 </entry>`;

const withEntries = (...entries: string[]) => baseXml.replace("<entry>", entries.join("") + "\n <entry>");

let feedXml = baseXml;
let telegramFails = false;
let calls: { discord: number; telegram: number };

function fakeFetch(input: RequestInfo | URL) {
  const url = String(input);
  if (url.includes("/feeds/videos.xml")) return Promise.resolve(new Response(feedXml, { status: 200 }));
  if (url.includes("youtube.com/shorts/")) return Promise.resolve(new Response(null, { status: 303 }));
  if (url.includes("discord.test")) {
    calls.discord++;
    return Promise.resolve(Response.json({ id: `m${calls.discord}` }));
  }
  if (url.includes("api.telegram.org")) {
    calls.telegram++;
    return Promise.resolve(
      telegramFails
        ? Response.json({ ok: false, description: "Bad Gateway" }, { status: 502 })
        : Response.json({ ok: true, result: { message_id: calls.telegram } }),
    );
  }
  return Promise.reject(new Error(`unexpected fetch ${url}`));
}

function makeEnv() {
  const mem = memoryKV();
  const env = {
    AIRWAVE: mem.kv,
    ROUTES: JSON.stringify([{ name: "studio", channel: CHANNEL, destinations: ["discord_main", "telegram_main"] }]),
    AI_ENABLED: "false",
    DISCORD_WEBHOOK_MAIN: "https://discord.test/api/webhooks/1/abc",
    TELEGRAM_BOT_TOKEN: "123:abc",
    TELEGRAM_CHAT_MAIN: "@studio",
  } as Env;
  return { env, mem };
}

/** Runs are minutes apart in real life; the lock is only held for 30 s. */
async function run(env: Env, mem: ReturnType<typeof memoryKV>) {
  mem.store.delete("lock:run");
  return runOnce(env, "cron");
}

beforeEach(() => {
  feedXml = baseXml;
  telegramFails = false;
  calls = { discord: 0, telegram: 0 };
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
});
afterEach(() => vi.unstubAllGlobals());

describe("runOnce", () => {
  it("first run seeds and posts nothing; a rerun posts nothing", async () => {
    const { env, mem } = makeEnv();
    const first = await run(env, mem);
    expect(first.seeded).toEqual(["studio"]);
    expect(first.posted).toBe(0);
    const second = await run(env, mem);
    expect(second.posted).toBe(0);
    expect(calls).toEqual({ discord: 0, telegram: 0 });
  });

  it("posts a new upload once to each destination, then never again", async () => {
    const { env, mem } = makeEnv();
    await run(env, mem);
    feedXml = withEntries(entry("NEWVIDEO001", "Brand New Film", "2026-12-02T10:00:00+00:00"));
    const r = await run(env, mem);
    expect(r.posted).toBe(2);
    expect(calls).toEqual({ discord: 1, telegram: 1 });

    await run(env, mem);
    await run(env, mem);
    expect(calls).toEqual({ discord: 1, telegram: 1 });
  });

  it("posts several uploads oldest first", async () => {
    const { env, mem } = makeEnv();
    await run(env, mem);
    feedXml = withEntries(
      entry("NEWVIDEO003", "Third", "2026-12-02T12:00:00+00:00"),
      entry("NEWVIDEO002", "Second", "2026-12-02T11:00:00+00:00"),
    );
    const r = await run(env, mem);
    const order = r.log.filter((l) => l.includes("discord_main")).map((l) => l.match(/"(.+)"/)![1]);
    expect(order).toEqual(["Second", "Third"]);
  });

  it("retries only the destination that failed", async () => {
    const { env, mem } = makeEnv();
    await run(env, mem);
    feedXml = withEntries(entry("NEWVIDEO001", "Brand New Film", "2026-12-02T10:00:00+00:00"));
    telegramFails = true;
    const r1 = await run(env, mem);
    expect(r1.posted).toBe(1);
    expect(r1.failed).toBe(1);

    telegramFails = false;
    const r2 = await run(env, mem);
    expect(r2.posted).toBe(1);
    expect(calls.discord).toBe(1); // not re-posted to Discord
    expect(calls.telegram).toBe(2);

    await run(env, mem);
    expect(calls).toEqual({ discord: 1, telegram: 2 });
  });

  it("gives up after 5 attempts and records a dead letter", async () => {
    const { env, mem } = makeEnv();
    await run(env, mem);
    feedXml = withEntries(entry("NEWVIDEO001", "Brand New Film", "2026-12-02T10:00:00+00:00"));
    telegramFails = true;
    for (let i = 0; i < 7; i++) await run(env, mem);
    expect(calls.telegram).toBe(5);
    expect(calls.discord).toBe(1);
    expect(mem.store.has("dead:NEWVIDEO001:telegram_main")).toBe(true);
    expect(JSON.parse(mem.store.get("log:dead")!)).toHaveLength(1);
  });

  it("skips a run while another holds the lock", async () => {
    const { env, mem } = makeEnv();
    await run(env, mem);
    const r = await runOnce(env, "manual"); // lock from the previous run is still fresh
    expect(r.locked).toBe(true);
  });

  it("a quiet run costs at most 2 KV writes (free tier is 1,000/day)", async () => {
    const { env, mem } = makeEnv();
    await run(env, mem);
    mem.store.delete("lock:run");
    const before = mem.writes();
    await runOnce(env, "cron");
    expect(mem.writes() - before).toBeLessThanOrEqual(2);
  });

  it("collapses quiet runs in the log", async () => {
    const { env, mem } = makeEnv();
    await run(env, mem);
    for (let i = 0; i < 4; i++) await run(env, mem);
    const runs = JSON.parse(mem.store.get("log:runs")!);
    expect(runs).toHaveLength(2); // the seed run + one collapsed quiet entry
    expect(runs[0].quiet).toBe(4);
  });

  it("keeps working when a destination has no secrets", async () => {
    const { env, mem } = makeEnv();
    delete env.TELEGRAM_BOT_TOKEN;
    await run(env, mem);
    feedXml = withEntries(entry("NEWVIDEO001", "Brand New Film", "2026-12-02T10:00:00+00:00"));
    const r = await run(env, mem);
    expect(r.posted).toBe(1);
    expect(calls.telegram).toBe(0);
  });
});
