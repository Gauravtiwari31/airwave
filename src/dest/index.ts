import type { Announcement, DestinationConfig, Env, SendResult } from "../types";
import { buildDiscordPayload, sendDiscord } from "./discord";
import { buildTelegramCaption, sendTelegram } from "./telegram";

export async function deliver(dest: DestinationConfig, a: Announcement, env: Env): Promise<SendResult> {
  try {
    if (dest.type === "discord") {
      return await sendDiscord(String(env[dest.webhookSecret]), buildDiscordPayload(a, dest.color));
    }
    return await sendTelegram(String(env[dest.botTokenSecret]), String(env[dest.chatSecret]), a);
  } catch (err) {
    return { ok: false, status: 0, error: `${dest.type}: ${(err as Error).message}` };
  }
}

/** What would be sent, without sending it (for /test?dry=1). */
export function preview(dest: DestinationConfig, a: Announcement) {
  return dest.type === "discord"
    ? { dest: dest.id, type: "discord", payload: buildDiscordPayload(a, dest.color) }
    : { dest: dest.id, type: "telegram", photo: a.video.thumbnail, caption: buildTelegramCaption(a) };
}
