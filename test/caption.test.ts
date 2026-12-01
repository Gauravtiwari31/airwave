import { describe, expect, it, vi } from "vitest";
import { fallbackCaption, getCaption, parseCaption } from "../src/ai/caption";
import type { Env, Video } from "../src/types";
import { memoryKV } from "./helpers/kv";

const video: Video = {
  id: "vid00000001", channelId: "UC", channelName: "Moon Devs", title: "Midnight Train (Official Trailer) #thriller",
  url: "https://www.youtube.com/watch?v=vid00000001", published: "2026-12-01T00:00:00Z", updated: "",
  thumbnail: "", description: "A night journey. #shortfilm", shortHint: false,
};

const geminiReply = (text: string) =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });

const env = (over: Partial<Env> = {}) => ({ AI_ENABLED: "true", GEMINI_API_KEY: "k", ...over }) as Env;

describe("fallbackCaption", () => {
  it("always gives a hook and 3-6 hashtags, creator tags first", () => {
    const c = fallbackCaption(video, false);
    expect(c.source).toBe("fallback");
    expect(c.hook).toBe("🎬 New release: Midnight Train (Official Trailer)");
    expect(c.hashtags[0]).toBe("#thriller");
    expect(c.hashtags).toContain("#shortfilm");
    expect(c.hashtags.length).toBeGreaterThanOrEqual(3);
    expect(c.hashtags.length).toBeLessThanOrEqual(6);
  });
  it("works for a one-word title", () => {
    const c = fallbackCaption({ ...video, title: "Hi", description: "", channelName: "X" }, true);
    expect(c.hashtags.length).toBeGreaterThanOrEqual(3);
    expect(c.hook).toContain("New Short");
  });
});

describe("parseCaption", () => {
  it("accepts valid JSON, even in code fences", () => {
    const c = parseCaption('```json\n{"hook":"All aboard.","hashtags":["Thriller","#ShortFilm","Trailer"]}\n```');
    expect(c).toEqual({ hook: "All aboard.", hashtags: ["#Thriller", "#ShortFilm", "#Trailer"], source: "ai" });
  });
  it.each([
    ["not json", "Sure! Here's a caption"],
    ["hook too long", JSON.stringify({ hook: "x".repeat(141), hashtags: ["a", "b", "c"] })],
    ["too few tags", JSON.stringify({ hook: "ok", hashtags: ["a"] })],
    ["tag with spaces", JSON.stringify({ hook: "ok", hashtags: ["a b", "c", "d"] })],
    ["missing key", JSON.stringify({ hashtags: ["a", "b", "c"] })],
  ])("rejects %s", (_name, raw) => expect(parseCaption(raw)).toBeNull());
});

describe("getCaption", () => {
  it("uses the AI answer when it is valid", async () => {
    const fetcher = vi.fn(async () => geminiReply('{"hook":"All aboard the midnight train.","hashtags":["Thriller","Trailer","ShortFilm"]}'));
    const c = await getCaption(video, false, env(), { fetcher: fetcher as unknown as typeof fetch });
    expect(c.source).toBe("ai");
    expect(c.hook).toBe("All aboard the midnight train.");
  });

  it("falls back on invalid JSON", async () => {
    const fetcher = vi.fn(async () => geminiReply("I can't do that"));
    const c = await getCaption(video, false, env(), { fetcher: fetcher as unknown as typeof fetch });
    expect(c.source).toBe("fallback");
  });

  it("falls back on HTTP errors", async () => {
    const fetcher = vi.fn(async () => new Response("quota", { status: 429 }));
    expect((await getCaption(video, false, env(), { fetcher: fetcher as unknown as typeof fetch })).source).toBe("fallback");
  });

  it("tries the lighter model when the first one is overloaded", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response("overloaded", { status: 503 }))
      .mockResolvedValueOnce(geminiReply('{"hook":"Second time lucky.","hashtags":["a1","b2","c3"]}'));
    const notes: string[] = [];
    const c = await getCaption(video, false, env(), { fetcher: fetcher as unknown as typeof fetch, log: (m) => notes.push(m) });
    expect(c.source).toBe("ai");
    expect(fetcher.mock.calls[1][0]).toContain("gemini-flash-lite-latest");
    expect(notes[0]).toContain("503");
  });

  it("falls back on timeout (5 s per model)", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_res, rej) => init.signal!.addEventListener("abort", () => rej(new Error("aborted")))),
    );
    const p = getCaption(video, false, env(), { fetcher: fetcher as unknown as typeof fetch });
    await vi.advanceTimersByTimeAsync(10_002);
    expect((await p).source).toBe("fallback");
    vi.useRealTimers();
  });

  it("does not call the AI when AI_ENABLED=false or no key", async () => {
    const fetcher = vi.fn();
    await getCaption(video, false, env({ AI_ENABLED: "false" }), { fetcher: fetcher as unknown as typeof fetch });
    await getCaption(video, false, env({ GEMINI_API_KEY: undefined }), { fetcher: fetcher as unknown as typeof fetch });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("caches per video so retries reuse the same copy", async () => {
    const { kv } = memoryKV();
    const fetcher = vi.fn(async () => geminiReply('{"hook":"Once.","hashtags":["a1","b2","c3"]}'));
    const a = await getCaption(video, false, env(), { kv, fetcher: fetcher as unknown as typeof fetch });
    const b = await getCaption(video, false, env(), { kv, fetcher: fetcher as unknown as typeof fetch });
    expect(a).toEqual(b);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
