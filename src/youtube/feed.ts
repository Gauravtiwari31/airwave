import { XMLParser } from "fast-xml-parser";
import type { Video } from "../types";

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  // Keep titles like "007" or "1984" as strings.
  parseTagValue: false,
  isArray: (name) => name === "entry" || name === "link",
});

export function feedUrl(channelId: string): string {
  return `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
}

const text = (v: unknown): string => {
  if (v == null) return "";
  if (typeof v === "object" && "#text" in (v as Record<string, unknown>)) {
    return String((v as Record<string, unknown>)["#text"]);
  }
  return String(v);
};

/** Parse a YouTube channel Atom feed into videos, newest first (feed order). */
export function parseFeed(xml: string): { channelName: string; videos: Video[] } {
  const doc = parser.parse(xml);
  const feed = doc?.feed;
  if (!feed) throw new Error("Not a YouTube feed");
  const channelName = text(feed.author?.name ?? feed.title);
  const entries: any[] = feed.entry ?? [];

  const videos: Video[] = entries
    .map((e) => {
      const id = text(e["yt:videoId"]);
      const links: any[] = e.link ?? [];
      const href = text(links.find((l) => l["@_rel"] === "alternate")?.["@_href"]);
      const group = e["media:group"] ?? {};
      return {
        id,
        channelId: text(e["yt:channelId"]),
        channelName: text(e.author?.name) || channelName,
        title: text(e.title || group["media:title"]),
        url: `https://www.youtube.com/watch?v=${id}`,
        published: text(e.published),
        updated: text(e.updated),
        thumbnail:
          text(group["media:thumbnail"]?.["@_url"]) || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
        description: text(group["media:description"]),
        shortHint: href.includes("/shorts/"),
      } satisfies Video;
    })
    .filter((v) => v.id);

  return { channelName, videos };
}

export async function fetchFeed(channelId: string): Promise<{ channelName: string; videos: Video[] }> {
  const res = await fetch(feedUrl(channelId), {
    headers: { "user-agent": "Airwave/1.0 (+release bot)" },
    cf: { cacheTtl: 60 },
  } as RequestInit);
  if (!res.ok) throw new Error(`Feed fetch failed: HTTP ${res.status}`);
  return parseFeed(await res.text());
}
