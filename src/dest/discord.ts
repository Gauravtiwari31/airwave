import type { Announcement, SendResult } from "../types";
import { label, truncate } from "./templates";

const LIMITS = { content: 2000, title: 256, description: 4096, author: 256 };

export function buildDiscordPayload(a: Announcement, color = 0xe4312b) {
  const { video, caption, isShort } = a;
  const content = truncate(`${caption.hook}\n${caption.hashtags.join(" ")}`, LIMITS.content);
  const snippet = video.description.replace(/\n{3,}/g, "\n\n").trim();
  return {
    content,
    allowed_mentions: { parse: [] as string[] }, // never ping @everyone from a video title
    embeds: [
      {
        title: truncate(video.title, LIMITS.title),
        url: isShort ? `https://www.youtube.com/shorts/${video.id}` : video.url,
        description: snippet ? truncate(snippet, 300) : undefined,
        color,
        author: { name: truncate(`${label(a.template, isShort)} · ${video.channelName}`, LIMITS.author) },
        image: { url: video.thumbnail },
        footer: { text: "Airwave" },
        timestamp: video.published || undefined,
      },
    ],
  };
}

export async function sendDiscord(
  webhookUrl: string,
  payload: unknown,
  fetcher: typeof fetch = fetch,
): Promise<SendResult> {
  const url = webhookUrl + (webhookUrl.includes("?") ? "&" : "?") + "wait=true";
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      const data: any = await res.json().catch(() => ({}));
      return { ok: true, status: res.status, messageId: data?.id };
    }
    const body: any = await res.json().catch(() => ({}));
    if (res.status === 429 && attempt === 0) {
      const wait = Math.min(Number(body?.retry_after ?? 1), 10);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    return { ok: false, status: res.status, error: `Discord ${res.status}: ${body?.message ?? "error"}` };
  }
  return { ok: false, status: 429, error: "Discord rate limited" };
}
