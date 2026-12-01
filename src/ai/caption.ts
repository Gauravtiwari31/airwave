import { z } from "zod";
import type { Caption, Env, Video } from "../types";
import { aiEnabled } from "../config";

export const CaptionSchema = z.object({
  hook: z.string().trim().min(1).max(140),
  hashtags: z
    .array(z.string().trim().regex(/^#?[\p{L}\p{N}_]+$/u))
    .min(3)
    .max(6),
});

const AI_TIMEOUT_MS = 5000;

const STOP = new Set(
  "the a an and or but of to in on at for with from by is are was were be this that these those it its my your our their his her i you we they me us new part official video short shorts full ft feat vs".split(
    " ",
  ),
);

const tag = (s: string) => "#" + s.replace(/^#/, "").replace(/[^\p{L}\p{N}_]/gu, "");

/** Deterministic copy used when AI is off or fails. Never throws. */
export function fallbackCaption(video: Video, isShort: boolean): Caption {
  const title = video.title.replace(/#[\p{L}\p{N}_]+/gu, "").replace(/\s+/g, " ").trim() || video.title;
  const hook = `🎬 New ${isShort ? "Short" : "release"}: ${title}`.slice(0, 140);

  const tags: string[] = [];
  const add = (t: string) => {
    const norm = tag(t);
    if (norm.length > 2 && !tags.some((x) => x.toLowerCase() === norm.toLowerCase())) tags.push(norm);
  };
  // Creator's own hashtags first: they already chose them.
  for (const m of `${video.title} ${video.description}`.matchAll(/#([\p{L}\p{N}_]+)/gu)) add(m[1]);
  for (const w of title.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (w.length > 3 && !STOP.has(w)) add(w);
  add(video.channelName.replace(/\s+/g, ""));
  if (isShort) add("shorts");
  while (tags.length < 3) add(["newrelease", "youtube", "nowstreaming"][tags.length] ?? "video");

  return { hook, hashtags: tags.slice(0, 6), source: "fallback" };
}

export function buildPrompt(video: Video, isShort: boolean): string {
  return [
    "You write announcement copy for a film and music studio's community channels (Discord, Telegram).",
    "Write ONE short hook line for this new YouTube upload and 3 to 6 hashtags.",
    "Rules:",
    "- Hook: at most 140 characters, at most one emoji, no clickbait, no ALL CAPS.",
    "- Only use facts that appear in the title or description. Do not invent names, dates, or claims.",
    "- Write in the same language as the title.",
    "- Hashtags: single words or CamelCase, no spaces, relevant to the content, no generic spam like #viral or #fyp.",
    'Reply with JSON only: {"hook": string, "hashtags": string[]}',
    "",
    `Channel: ${video.channelName}`,
    `Format: ${isShort ? "YouTube Short (vertical, under 60s)" : "YouTube video"}`,
    `Title: ${video.title}`,
    `Description: ${video.description.slice(0, 500)}`,
  ].join("\n");
}

/** Strip ```json fences if a model adds them, then validate. */
export function parseCaption(raw: string): Caption | null {
  try {
    const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    const parsed = CaptionSchema.safeParse(JSON.parse(cleaned));
    if (!parsed.success) return null;
    return {
      hook: parsed.data.hook,
      hashtags: parsed.data.hashtags.map(tag),
      source: "ai",
    };
  } catch {
    return null;
  }
}

/** Tried in order: the configured model, then a lighter one (free-tier 503s are common). */
export function geminiModels(env: Env): string[] {
  return [...new Set([env.GEMINI_MODEL || "gemini-flash-latest", "gemini-flash-lite-latest"])];
}

async function callGemini(prompt: string, env: Env, fetcher: typeof fetch, model: string): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), AI_TIMEOUT_MS);
  try {
    const res = await fetcher(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        signal: ctrl.signal,
        headers: { "content-type": "application/json", "x-goog-api-key": String(env.GEMINI_API_KEY) },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json", temperature: 0.7, maxOutputTokens: 300 },
        }),
      },
    );
    if (!res.ok) throw new Error(`${model} HTTP ${res.status}`);
    const data: any = await res.json();
    return data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") ?? "";
  } finally {
    clearTimeout(timer);
  }
}

/**
 * AI copy with a guaranteed fallback. The result is cached per video so retries
 * don't call the AI again and every destination gets the same words.
 */
export async function getCaption(
  video: Video,
  isShort: boolean,
  env: Env,
  opts: { kv?: KVNamespace; fetcher?: typeof fetch; log?: (msg: string) => void } = {},
): Promise<Caption> {
  const key = `ai:${video.id}`;
  if (opts.kv) {
    const cached = await opts.kv.get<Caption>(key, "json");
    if (cached) return cached;
  }

  let caption = fallbackCaption(video, isShort);
  if (aiEnabled(env)) {
    const prompt = buildPrompt(video, isShort);
    for (const model of geminiModels(env)) {
      try {
        const parsed = parseCaption(await callGemini(prompt, env, opts.fetcher ?? fetch, model));
        if (parsed) {
          caption = parsed;
          break;
        }
        opts.log?.(`AI (${model}) returned invalid JSON for ${video.id}`);
      } catch (err) {
        opts.log?.(`AI failed for ${video.id}: ${(err as Error).message}`);
      }
    }
    if (caption.source === "fallback") opts.log?.(`Using template caption for ${video.id}`);
  }

  // AI copy is kept for 30 days. A fallback is kept only briefly, so a temporary AI outage
  // doesn't lock this video out of AI copy; within one run every destination still shares it.
  const ttl = caption.source === "ai" ? 60 * 60 * 24 * 30 : 60 * 10;
  if (opts.kv) await opts.kv.put(key, JSON.stringify(caption), { expirationTtl: ttl });
  return caption;
}
