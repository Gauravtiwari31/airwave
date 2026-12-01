import { aiEnabled, isConfigured, loadDestinations, loadRoutes } from "./config";
import { buildAnnouncement, runOnce } from "./core/run";
import { State } from "./core/state";
import { deliver, preview } from "./dest";
import { buildTelegramCaption, escapeHtml, sendTelegramText } from "./dest/telegram";
import type { Env, Route } from "./types";
import { renderStatus } from "./web/status";
import { fetchFeed } from "./youtube/feed";
import { resolveChannel } from "./youtube/resolve";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function authorized(req: Request, env: Env): Response | null {
  if (!env.ADMIN_TOKEN) return json({ error: "ADMIN_TOKEN is not set; admin routes are disabled" }, 503);
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  return safeEqual(given, String(env.ADMIN_TOKEN)) ? null : json({ error: "unauthorized" }, 401);
}

/** Secret Telegram must echo back on webhook calls; derived so ADMIN_TOKEN itself never leaves the worker. */
async function telegramSecret(env: Env): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`tg:${env.ADMIN_TOKEN}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
}

function pickRoute(env: Env, name: string | null): Route {
  const routes = loadRoutes(env);
  const route = name ? routes.find((r) => r.name === name) : routes[0];
  if (!route) throw new Error(`No route named "${name}"`);
  return route;
}

async function latestVideo(env: Env, route: Route) {
  const channelId = await resolveChannel(route.channel, env.AIRWAVE);
  const { videos } = await fetchFeed(channelId);
  if (!videos.length) throw new Error("The channel feed has no videos");
  return videos[0];
}

/** POST /test — re-announce the latest upload. Dry run by default; never marks anything as sent. */
async function handleTest(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const dry = url.searchParams.get("dry") !== "0";
  const route = pickRoute(env, url.searchParams.get("route"));
  const video = await latestVideo(env, route);
  const notes: string[] = [];
  const a = await buildAnnouncement(video, route, env, (m) => notes.push(m));
  const only = url.searchParams.get("dest");
  const dests = loadDestinations(env).filter((d) => route.destinations.includes(d.id) && (!only || d.id === only));

  if (dry) {
    return json({ mode: "dry-run", route: route.name, video, isShort: a.isShort, caption: a.caption, notes, previews: dests.map((d) => preview(d, a)) });
  }
  const results = [];
  for (const d of dests) {
    results.push({ dest: d.id, ...(isConfigured(d, env) ? await deliver(d, a, env) : { ok: false, error: "not configured" }) });
  }
  return json({ mode: "live", route: route.name, video: { id: video.id, title: video.title }, results });
}

/** Telegram bot commands: /latest and /start. */
async function handleTelegram(req: Request, env: Env): Promise<Response> {
  if (!env.ADMIN_TOKEN || !env.TELEGRAM_BOT_TOKEN) return new Response("disabled", { status: 404 });
  const secret = req.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!safeEqual(secret, await telegramSecret(env))) return new Response("forbidden", { status: 403 });

  const update: any = await req.json().catch(() => ({}));
  const msg = update.message ?? update.channel_post;
  const text: string = msg?.text ?? "";
  const chatId = msg?.chat?.id;
  if (!chatId) return new Response("ok");

  const command = text.split(/[\s@]/)[0].toLowerCase();
  const token = String(env.TELEGRAM_BOT_TOKEN);
  try {
    if (command === "/latest") {
      const route = pickRoute(env, text.split(/\s+/)[1] ?? null);
      const video = await latestVideo(env, route);
      const a = await buildAnnouncement(video, route, env);
      await sendTelegramText(token, chatId, buildTelegramCaption(a));
    } else if (command === "/start" || command === "/help") {
      const names = loadRoutes(env).map((r) => escapeHtml(r.name)).join(", ");
      await sendTelegramText(
        token,
        chatId,
        `<b>Airwave</b> announces new YouTube uploads here.\n\n/latest — the newest upload\n/latest &lt;route&gt; — newest from one route (${names})`,
      );
    }
  } catch (err) {
    await sendTelegramText(token, chatId, `Couldn't fetch that: ${escapeHtml((err as Error).message)}`);
  }
  return new Response("ok");
}

/** POST /admin/telegram-check — why can't the bot post? Describes the chat value without revealing it. */
async function telegramCheck(env: Env): Promise<Response> {
  const token = String(env.TELEGRAM_BOT_TOKEN ?? "");
  const chat = String(env.TELEGRAM_CHAT_MAIN ?? "");
  const tg = (method: string, body: unknown) =>
    fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => r.json() as Promise<any>);
  const me = await tg("getMe", {});
  const got = await tg("getChat", { chat_id: chat.trim() });
  return json({
    bot: me.ok ? `@${me.result.username}` : `token rejected: ${me.description}`,
    chatValue: {
      length: chat.length,
      startsWith: chat.slice(0, 1) === "@" ? "@" : chat.startsWith("-100") ? "-100" : /^-?\d/.test(chat) ? "a number (not -100…)" : "a letter (missing @?)",
      hasSpacesOrNewlines: chat !== chat.trim() || /\s/.test(chat),
      looksLikeLink: /t\.me|https?:/.test(chat),
    },
    getChat: got.ok ? { ok: true, type: got.result.type, title: got.result.title } : { ok: false, error: got.description },
  });
}

/** POST /admin/telegram-webhook — point the bot's commands at this worker. */
async function setTelegramWebhook(req: Request, env: Env): Promise<Response> {
  if (!env.TELEGRAM_BOT_TOKEN) return json({ error: "TELEGRAM_BOT_TOKEN is not set" }, 400);
  const hook = new URL("/telegram/webhook", req.url).toString();
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/setWebhook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: hook, secret_token: await telegramSecret(env), allowed_updates: ["message", "channel_post"] }),
  });
  return json({ webhook: hook, telegram: await res.json() });
}

async function health(env: Env) {
  const { runs, dead } = await new State(env.AIRWAVE).getLogs();
  const last = runs[0];
  const lastAt = last ? Date.parse(last.until ?? last.at) : 0;
  return {
    ok: Boolean(last) && Date.now() - lastAt < 15 * 60 * 1000 && last.errors.length === 0,
    lastRun: last ? (last.until ?? last.at) : null,
    lastErrors: last?.errors ?? [],
    deadLetters: dead.length,
    ai: aiEnabled(env) ? "on" : "off (template fallback)",
  };
}

export default {
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runOnce(env, "cron").then((s) => s.log.forEach((l) => console.log(l))));
  },

  async fetch(req: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(req.url);
    try {
      if (req.method === "GET" && pathname === "/") {
        return new Response(await renderStatus(env), {
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
        });
      }
      if (req.method === "GET" && pathname === "/health") return json(await health(env));
      if (req.method === "POST" && pathname === "/telegram/webhook") return handleTelegram(req, env);

      if (req.method === "POST" && ["/run", "/test", "/admin/telegram-webhook", "/admin/telegram-check"].includes(pathname)) {
        const denied = authorized(req, env);
        if (denied) return denied;
        if (pathname === "/admin/telegram-check") return telegramCheck(env);
        if (pathname === "/run") {
          const summary = await runOnce(env, "manual");
          return json(summary, summary.locked ? 409 : 200);
        }
        if (pathname === "/test") return handleTest(req, env);
        return setTelegramWebhook(req, env);
      }
      return json({ error: "not found", routes: ["GET /", "GET /health", "POST /run", "POST /test?dry=1&route=name"] }, 404);
    } catch (err) {
      return json({ error: (err as Error).message }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
