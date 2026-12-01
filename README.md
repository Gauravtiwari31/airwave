# Airwave

A YouTube release bot. When a channel uploads, Airwave posts it to Discord and Telegram within minutes, with a ready-to-post hook line and hashtags. It runs on Cloudflare Workers, so it stays on when your laptop is closed.

- **Live status page:** https://airwave.gauravt9431.workers.dev
- **Announcements land in:** Telegram [@ghanimation31](https://t.me/ghanimation31) and a Discord channel
- **Demo video (1 min):** https://youtu.be/C0-zZcn7kzM — a real Short uploaded at 17:11 UTC is posted to Discord and Telegram by the 17:15 scheduled check, then a rerun posts nothing.

<!-- Screenshot of the Discord embed and Telegram post goes here -->

## How it works

```
           ┌──────────── Cron (every 5 min) ────────────┐
           ▼                                            │
 YouTube RSS feed ──► parse ──► diff vs KV ──► for each new video, oldest first:
 (no key, no quota)                              ├─ Short or video?
                                                 ├─ hook + hashtags (Gemini, template fallback)
                                                 ├─ Discord webhook (rich embed)
                                                 ├─ Telegram Bot API (photo + caption)
                                                 └─ mark sent per destination in KV

 GET  /        status page: last check, next check, recent posts, run log, dead letters
 GET  /health  JSON health
 POST /run     check now                        (Authorization: Bearer ADMIN_TOKEN)
 POST /test    preview the latest upload        (?dry=0 to really post, ?route=name, ?dest=id)
 POST /admin/telegram-check   why can't the bot post? (checks the chat without revealing it)
 POST /telegram/webhook   bot commands: /latest, /start
```

## Run it

You need Node 18+ and a free Cloudflare account.

```bash
git clone <this repo> && cd airwave
npm install
npx wrangler login
npx wrangler kv namespace create AIRWAVE        # paste the id into wrangler.toml
npx wrangler secret put DISCORD_WEBHOOK_MAIN    # and the other secrets below
npx wrangler deploy
```

| Secret | Where it comes from |
|---|---|
| `DISCORD_WEBHOOK_MAIN` | Discord channel → Edit → Integrations → Webhooks → New webhook → Copy URL |
| `TELEGRAM_BOT_TOKEN` | Message @BotFather → `/newbot` |
| `TELEGRAM_CHAT_MAIN` | `@yourchannel` or the `-100…` chat id. Add the bot to the channel as an admin. |
| `GEMINI_API_KEY` | Optional. aistudio.google.com → Get API key. Without it, the template caption is used. |
| `ADMIN_TOKEN` | Any long random string. Protects `/run` and `/test`. |

Leave a secret out and that destination is skipped; the rest keep working.

**Local dev:** copy `.dev.vars.example` to `.dev.vars`, then `npm run dev`. Trigger the cron with `curl "localhost:8787/__scheduled?cron=*/5+*+*+*+*"`.

**Try it after deploying:**

```bash
curl -X POST "$URL/test" -H "Authorization: Bearer $ADMIN_TOKEN"        # preview, sends nothing
curl -X POST "$URL/test?dry=0" -H "Authorization: Bearer $ADMIN_TOKEN"  # really post the latest upload
curl -X POST "$URL/run" -H "Authorization: Bearer $ADMIN_TOKEN"         # check for new uploads now
curl -X POST "$URL/admin/telegram-webhook" -H "Authorization: Bearer $ADMIN_TOKEN"  # enable /latest in Telegram
```

## Config

Channels and destinations live in `wrangler.toml`, not in code. Each route maps one channel to some destinations:

```toml
ROUTES = '''
[
  { "name": "films", "channel": "@studiofilms", "destinations": ["discord_trailers", "telegram_main"], "template": "trailer" },
  { "name": "music", "channel": "UCxxxxxxxxxxxxxxxxxxxxxx", "destinations": ["discord_releases"], "template": "music" }
]
'''
DESTINATIONS = '''
[
  { "id": "discord_trailers", "type": "discord", "webhookSecret": "DISCORD_WEBHOOK_TRAILERS" },
  { "id": "discord_releases", "type": "discord", "webhookSecret": "DISCORD_WEBHOOK_RELEASES", "color": 3447003 },
  { "id": "telegram_main", "type": "telegram", "botTokenSecret": "TELEGRAM_BOT_TOKEN", "chatSecret": "TELEGRAM_CHAT_MAIN" }
]
'''
```

- `channel` takes an `@handle` (resolved once and cached) or a `UC…` channel id.
- `template` is `default`, `music`, `film` or `trailer`. It changes the label, e.g. "🎵 New release" vs "🍿 New trailer".
- Destinations name the secret that holds their URL or token, so no secret is ever in the config.
- `AI_ENABLED = "false"` turns the AI off. `MAX_POSTS_PER_RUN` sets the backlog guard (default 5).

## Guarantees

- **No spam on day one.** The first time a route runs it remembers every video already in the feed and posts nothing.
- **Never twice.** Deduped on video id, so a title edit doesn't repost. Each destination keeps its own "sent" record, written only after a 2xx response, and is checked before every send.
- **Partial failures retry only what failed.** If Discord succeeds and Telegram fails, the next run retries Telegram alone.
- **Retries stop.** After 5 failed attempts a delivery becomes a dead letter, shown on the status page.
- **No floods.** At most 5 posts per run (the newest), posted oldest first. Older backlog is marked seen and logged.
- **No overlapping runs.** A short KV lock.
- **AI can't break it.** Gemini output is validated against a schema (hook ≤ 140 chars, 3–6 hashtags). If the main model is overloaded (free-tier 503s are common) a lighter model is tried; on timeout (5 s), bad JSON or no key, a template caption is used. AI copy is cached per video so retries and both destinations get the same words; a template caption is cached for only 10 minutes so a brief outage doesn't lock a video out of AI copy.
- **Safe output.** Telegram captions are HTML-escaped and kept under 1,024 characters. Discord embeds respect their limits and mentions are disabled, so a title can't ping `@everyone`.
- **Cheap to run.** A quiet check costs 2 KV writes, which fits the free tier's 1,000/day at a 5-minute cron.

`npm test` runs 43 tests: feed parsing against a real feed snapshot, seeding, dedupe, ordering, the backlog guard, retry-only-the-failed-destination, dead letters, the lock, the KV write budget, caption validation and fallback, and Telegram/Discord formatting limits.

## Known limits

- **Latency.** YouTube's RSS feed can lag a new upload by up to about 15 minutes. Add the 5-minute cron and the worst case is about 20 minutes.
- **Premieres and live streams** can appear in the feed before they're public, so they may be announced early.
- **Only the latest 15 uploads** are in the feed. If the bot were down long enough for more than 15 uploads, the older ones would never be seen (the backlog guard limits posting anyway).
- KV is eventually consistent, so the lock narrows races between runs rather than ruling them out. The 5-minute cron keeps runs far apart.

## What I'd add next

- **WebSub push** instead of polling, for near-instant announcements.
- **Premiere and live handling:** check the video's status and announce when it actually goes live.
- **Per-route message templates** editable from the status page, and a "post again" button for dead letters.
- **More destinations:** X/Bluesky, Slack, an email digest.
