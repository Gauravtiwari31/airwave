import { describe, expect, it } from "vitest";
import { buildDiscordPayload } from "../src/dest/discord";
import { buildTelegramCaption, CAPTION_LIMIT } from "../src/dest/telegram";
import { truncate } from "../src/dest/templates";
import type { Announcement } from "../src/types";

const ann = (over: Partial<Announcement["video"]> = {}, hook = "A quiet heist goes loud."): Announcement => ({
  video: {
    id: "abc123def45", channelId: "UC", channelName: "Moon <Studio> & Co", title: "Night Shift", url: "https://www.youtube.com/watch?v=abc123def45",
    published: "2026-12-01T00:00:00Z", updated: "", thumbnail: "https://i.ytimg.com/vi/abc123def45/hqdefault.jpg", description: "A short film.", shortHint: false, ...over,
  },
  isShort: false,
  caption: { hook, hashtags: ["#ShortFilm", "#Heist", "#Night"], source: "ai" },
  template: "default",
});

describe("telegram caption", () => {
  it("escapes HTML in every user-controlled field", () => {
    const c = buildTelegramCaption(ann({ title: "<script>alert(1)</script> & more" }, "1 < 2 > 0 & done"));
    expect(c).not.toContain("<script>");
    expect(c).toContain("&lt;script&gt;");
    expect(c).toContain("Moon &lt;Studio&gt; &amp; Co");
    expect(c).toContain("1 &lt; 2 &gt; 0 &amp; done");
  });

  it("stays under 1,024 characters with a huge title and hook", () => {
    const c = buildTelegramCaption(ann({ title: "&".repeat(900) }, "<".repeat(900)));
    expect(c.length).toBeLessThanOrEqual(CAPTION_LIMIT);
    // Never cut an entity in half.
    expect(c).not.toMatch(/&(?!(?:amp|lt|gt|quot);)/);
    expect(c).toContain("Watch on YouTube");
  });

  it("links Shorts to /shorts/", () => {
    const a = ann();
    a.isShort = true;
    expect(buildTelegramCaption(a)).toContain("https://www.youtube.com/shorts/abc123def45");
    expect(buildTelegramCaption(a)).toContain("New Short");
  });
});

describe("discord payload", () => {
  it("respects embed limits", () => {
    const p = buildDiscordPayload(ann({ title: "x".repeat(400), description: "y".repeat(5000) }, "z".repeat(140)));
    expect(p.embeds[0].title.length).toBeLessThanOrEqual(256);
    expect(p.embeds[0].description!.length).toBeLessThanOrEqual(4096);
    expect(p.content.length).toBeLessThanOrEqual(2000);
  });
  it("never pings @everyone from a title", () => {
    const p = buildDiscordPayload(ann({ title: "@everyone look" }));
    expect(p.allowed_mentions.parse).toEqual([]);
  });
  it("uses the route template label", () => {
    const a = ann();
    a.template = "music";
    expect(buildDiscordPayload(a).embeds[0].author.name).toContain("New release");
  });
});

describe("truncate", () => {
  it("leaves short strings alone", () => expect(truncate("hi", 10)).toBe("hi"));
  it("cuts on a word boundary with an ellipsis", () => {
    const out = truncate("the quick brown fox jumps", 15);
    expect(out.length).toBeLessThanOrEqual(15);
    expect(out.endsWith("…")).toBe(true);
  });
});
