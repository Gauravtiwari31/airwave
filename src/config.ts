import { z } from "zod";
import type { DestinationConfig, Env, Route } from "./types";

const RouteSchema = z.object({
  name: z.string().min(1),
  channel: z.string().min(2),
  destinations: z.array(z.string().min(1)).min(1),
  template: z.string().optional(),
});

const DestSchema = z.discriminatedUnion("type", [
  z.object({
    id: z.string(),
    type: z.literal("discord"),
    webhookSecret: z.string(),
    color: z.number().int().optional(),
  }),
  z.object({
    id: z.string(),
    type: z.literal("telegram"),
    botTokenSecret: z.string(),
    chatSecret: z.string(),
  }),
]);

/** Destinations used when DESTINATIONS is not set: one Discord, one Telegram. */
export const DEFAULT_DESTINATIONS: DestinationConfig[] = [
  { id: "discord_main", type: "discord", webhookSecret: "DISCORD_WEBHOOK_MAIN", color: 0xe4312b },
  { id: "telegram_main", type: "telegram", botTokenSecret: "TELEGRAM_BOT_TOKEN", chatSecret: "TELEGRAM_CHAT_MAIN" },
];

export function loadRoutes(env: Env): Route[] {
  if (!env.ROUTES) throw new Error("ROUTES is not configured");
  return z.array(RouteSchema).min(1).parse(JSON.parse(env.ROUTES));
}

export function loadDestinations(env: Env): DestinationConfig[] {
  if (!env.DESTINATIONS) return DEFAULT_DESTINATIONS;
  return z.array(DestSchema).parse(JSON.parse(env.DESTINATIONS));
}

/** A destination is usable only when its secrets are present. */
export function isConfigured(d: DestinationConfig, env: Env): boolean {
  if (d.type === "discord") return Boolean(env[d.webhookSecret]);
  return Boolean(env[d.botTokenSecret]) && Boolean(env[d.chatSecret]);
}

export function aiEnabled(env: Env): boolean {
  return (env.AI_ENABLED ?? "true").toLowerCase() !== "false" && Boolean(env.GEMINI_API_KEY);
}

export function maxPostsPerRun(env: Env): number {
  const n = Number(env.MAX_POSTS_PER_RUN ?? 5);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 5;
}
