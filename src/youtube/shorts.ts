import type { Video } from "../types";

/**
 * Is this video a Short?
 * 1. The feed's alternate link already points at /shorts/ for Shorts: free and reliable.
 * 2. Otherwise ask YouTube: /shorts/<id> answers 200 for a Short and redirects to /watch for a normal video.
 * Cached in KV so each video costs at most one request.
 */
export async function isShort(video: Video, kv: KVNamespace): Promise<boolean> {
  if (video.shortHint) return true;
  const key = `short:${video.id}`;
  const cached = await kv.get(key);
  if (cached !== null) return cached === "1";

  let short = false;
  try {
    const res = await fetch(`https://www.youtube.com/shorts/${video.id}`, {
      method: "HEAD",
      redirect: "manual",
      headers: { "user-agent": "Mozilla/5.0 (compatible; Airwave/1.0)" },
    });
    short = res.status === 200;
  } catch {
    short = false;
  }
  await kv.put(key, short ? "1" : "0", { expirationTtl: 60 * 60 * 24 * 30 });
  return short;
}
