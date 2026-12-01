const CHANNEL_ID = /^UC[\w-]{22}$/;

/** Pull a channel id out of a channel page's HTML. */
export function extractChannelId(html: string): string | null {
  const patterns = [
    /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/,
    /<meta itemprop="(?:channelId|identifier)" content="(UC[\w-]{22})"/,
    /channel_id=(UC[\w-]{22})/,
    /"externalId":"(UC[\w-]{22})"/,
    /"channelId":"(UC[\w-]{22})"/,
  ];
  for (const p of patterns) {
    const m = html.match(p);
    if (m) return m[1];
  }
  return null;
}

/** Resolve "@handle" (or a raw UC… id) to a channel id. Cached in KV forever. */
export async function resolveChannel(channel: string, kv: KVNamespace): Promise<string> {
  const c = channel.trim();
  if (CHANNEL_ID.test(c)) return c;

  const handle = c.startsWith("@") ? c : `@${c}`;
  const key = `handle:${handle.toLowerCase()}`;
  const cached = await kv.get(key);
  if (cached) return cached;

  const res = await fetch(`https://www.youtube.com/${encodeURIComponent(handle)}`, {
    headers: {
      "user-agent": "Mozilla/5.0 (compatible; Airwave/1.0)",
      "accept-language": "en",
      // Skip the EU consent interstitial.
      cookie: "CONSENT=YES+1",
    },
  });
  if (!res.ok) throw new Error(`Could not load ${handle}: HTTP ${res.status}`);
  const id = extractChannelId(await res.text());
  if (!id) throw new Error(`Could not find a channel id for ${handle}; set the UC… id in ROUTES instead`);
  await kv.put(key, id);
  return id;
}
