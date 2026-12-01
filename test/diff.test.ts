import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { diffFeed, mergeSeen } from "../src/core/diff";
import { parseFeed } from "../src/youtube/feed";
import type { Video } from "../src/types";

const xml = readFileSync(new URL("./fixtures/feed.xml", import.meta.url), "utf8");
const { channelName, videos } = parseFeed(xml);

const v = (id: string, published: string): Video => ({
  id, published, channelId: "UC", channelName: "c", title: id, url: "", updated: published, thumbnail: "", description: "", shortHint: false,
});

describe("parseFeed", () => {
  it("reads the real feed snapshot", () => {
    expect(channelName).toBe("KahaniVerse");
    expect(videos).toHaveLength(15);
    const first = videos[0];
    expect(first.id).toMatch(/^[\w-]{11}$/);
    expect(first.url).toBe(`https://www.youtube.com/watch?v=${first.id}`);
    expect(first.thumbnail).toContain(first.id);
    expect(first.title.length).toBeGreaterThan(0);
    expect(first.description.length).toBeGreaterThan(0);
  });
  it("flags Shorts from the feed's /shorts/ link", () => {
    expect(videos.some((x) => x.shortHint)).toBe(true);
  });
  it("rejects non-feeds", () => {
    expect(() => parseFeed("<html></html>")).toThrow();
  });
});

describe("diffFeed", () => {
  it("seeds on first run and posts nothing", () => {
    const d = diffFeed(videos, null, 5);
    expect(d).toEqual({ seeded: true, toPost: [], skipped: [] });
  });

  it("posts nothing when everything was seen", () => {
    const d = diffFeed(videos, videos.map((x) => x.id), 5);
    expect(d.toPost).toEqual([]);
  });

  it("finds only unseen videos, oldest first", () => {
    const feed = [v("c", "2026-12-03T00:00:00Z"), v("b", "2026-12-02T00:00:00Z"), v("a", "2026-12-01T00:00:00Z")];
    const d = diffFeed(feed, ["a"], 5);
    expect(d.toPost.map((x) => x.id)).toEqual(["b", "c"]);
  });

  it("ignores edits: same id with a new updated time is not new", () => {
    const edited = { ...v("a", "2026-12-01T00:00:00Z"), updated: "2026-12-09T00:00:00Z", title: "renamed" };
    expect(diffFeed([edited], ["a"], 5).toPost).toEqual([]);
  });

  it("backlog guard keeps the newest N and skips the rest", () => {
    const feed = Array.from({ length: 8 }, (_, i) => v(`v${i}`, `2026-12-0${i + 1}T00:00:00Z`));
    const d = diffFeed(feed, [], 5);
    expect(d.toPost.map((x) => x.id)).toEqual(["v3", "v4", "v5", "v6", "v7"]);
    expect(d.skipped.map((x) => x.id).sort()).toEqual(["v0", "v1", "v2"]);
  });

  it("dedupes repeated ids inside one feed", () => {
    const d = diffFeed([v("a", "2026-12-01T00:00:00Z"), v("a", "2026-12-01T00:00:00Z")], [], 5);
    expect(d.toPost).toHaveLength(1);
  });
});

describe("mergeSeen", () => {
  it("caps the list and keeps the newest ids", () => {
    const seen = Array.from({ length: 200 }, (_, i) => `s${i}`);
    const out = mergeSeen(seen, ["new"]);
    expect(out).toHaveLength(200);
    expect(out.at(-1)).toBe("new");
    expect(out[0]).toBe("s1");
  });
  it("does not duplicate ids", () => {
    expect(mergeSeen(["a", "b"], ["a"])).toEqual(["b", "a"]);
  });
});
