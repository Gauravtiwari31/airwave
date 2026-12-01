import type { Announcement, SendResult } from "../types";
import { label, truncate } from "./templates";

export const CAPTION_LIMIT = 1024;

export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * HTML caption for sendPhoto. Telegram caps captions at 1,024 characters, so the title
 * and hook are shortened (before escaping, so no entity is ever cut in half) until it fits.
 */
export function buildTelegramCaption(a: Announcement): string {
  const { video, caption, isShort } = a;
  const url = isShort ? `https://www.youtube.com/shorts/${video.id}` : video.url;
  const render = (title: string, hook: string) =>
    [
      `<b>${escapeHtml(label(a.template, isShort))} · ${escapeHtml(video.channelName)}</b>`,
      "",
      `<b>${escapeHtml(title)}</b>`,
      "",
      escapeHtml(hook),
      "",
      `<a href="${escapeHtml(url)}">▶ Watch on YouTube</a>`,
      "",
      escapeHtml(caption.hashtags.join(" ")),
    ].join("\n");

  let title = video.title;
  let hook = caption.hook;
  let out = render(title, hook);
  while (out.length > CAPTION_LIMIT && (hook.length > 20 || title.length > 20)) {
    const over = out.length - CAPTION_LIMIT;
    if (hook.length > 20) hook = truncate(hook, Math.max(20, hook.length - over - 1));
    else title = truncate(title, Math.max(20, title.length - over - 1));
    out = render(title, hook);
  }
  return out.length > CAPTION_LIMIT ? out.slice(0, CAPTION_LIMIT) : out;
}

async function call(token: string, method: string, body: unknown, fetcher: typeof fetch) {
  const res = await fetcher(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data: any = await res.json().catch(() => ({}));
  return { res, data };
}

export async function sendTelegram(
  token: string,
  chatId: string,
  a: Announcement,
  fetcher: typeof fetch = fetch,
): Promise<SendResult> {
  const caption = buildTelegramCaption(a);
  let method = "sendPhoto";
  let body: Record<string, unknown> = { chat_id: chatId, photo: a.video.thumbnail, caption, parse_mode: "HTML" };

  for (let attempt = 0; attempt < 3; attempt++) {
    const { res, data } = await call(token, method, body, fetcher);
    if (data?.ok) return { ok: true, status: res.status, messageId: String(data.result?.message_id ?? "") };

    const desc: string = data?.description ?? `HTTP ${res.status}`;
    if (res.status === 429 && attempt === 0) {
      const wait = Math.min(Number(data?.parameters?.retry_after ?? 1), 10);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    // Thumbnail rejected? Still announce, as a text message with a link preview.
    if (res.status === 400 && method === "sendPhoto" && /photo|image|file|url/i.test(desc)) {
      method = "sendMessage";
      body = { chat_id: chatId, text: caption, parse_mode: "HTML" };
      continue;
    }
    return { ok: false, status: res.status, error: `Telegram ${res.status}: ${desc}` };
  }
  return { ok: false, status: 0, error: "Telegram send failed" };
}

export async function sendTelegramText(token: string, chatId: string | number, html: string, fetcher: typeof fetch = fetch) {
  return call(token, "sendMessage", { chat_id: chatId, text: html, parse_mode: "HTML" }, fetcher);
}
