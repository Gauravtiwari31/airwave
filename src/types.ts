export interface Env {
  AIRWAVE: KVNamespace;
  ROUTES?: string;
  DESTINATIONS?: string;
  AI_ENABLED?: string;
  GEMINI_MODEL?: string;
  MAX_POSTS_PER_RUN?: string;
  // Secrets
  DISCORD_WEBHOOK_MAIN?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_MAIN?: string;
  GEMINI_API_KEY?: string;
  ADMIN_TOKEN?: string;
  // Any other secret referenced from DESTINATIONS
  [key: string]: unknown;
}

export interface Video {
  id: string;
  channelId: string;
  channelName: string;
  title: string;
  url: string;
  published: string;
  updated: string;
  thumbnail: string;
  description: string;
  /** Hint from the feed: the alternate link points at /shorts/. */
  shortHint: boolean;
}

export interface Caption {
  hook: string;
  hashtags: string[];
  source: "ai" | "fallback";
}

export interface Announcement {
  video: Video;
  isShort: boolean;
  caption: Caption;
  template: string;
}

export type DestinationConfig =
  | { id: string; type: "discord"; webhookSecret: string; color?: number }
  | { id: string; type: "telegram"; botTokenSecret: string; chatSecret: string };

export interface Route {
  name: string;
  channel: string; // @handle or UC… channel id
  destinations: string[];
  template?: string;
}

export interface SendResult {
  ok: boolean;
  status: number;
  messageId?: string;
  error?: string;
}
