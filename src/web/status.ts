import { aiEnabled, isConfigured, loadDestinations, loadRoutes } from "../config";
import { State, type RunLog } from "../core/state";
import type { Env, Route } from "../types";

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Relative times are filled in by the browser; the UTC time is the no-JS fallback and the tooltip. */
const time = (iso?: string) => (iso ? `<time datetime="${esc(iso)}">${esc(iso.slice(0, 16).replace("T", " "))} UTC</time>` : "—");

function nextCron(now = Date.now(), everyMin = 5): string {
  const step = everyMin * 60 * 1000;
  return new Date(Math.ceil((now + 1000) / step) * step).toISOString();
}

const isQuiet = (r: RunLog) => !r.posted && !r.failed && !r.seeded.length && !r.skipped && !r.errors.length;

function runLine(r: RunLog): string {
  const bits: string[] = [];
  if (isQuiet(r)) bits.push(r.quiet && r.quiet > 1 ? `${r.quiet} quiet checks, nothing new` : "quiet check, nothing new");
  if (r.seeded.length) bits.push(`first run for ${r.seeded.map(esc).join(", ")}: remembered what's there, posted nothing`);
  if (r.posted) bits.push(`<b>${r.posted} posted</b>`);
  if (r.failed) bits.push(`<span class="red">${r.failed} failed, will retry</span>`);
  if (r.skipped) bits.push(`${r.skipped} skipped by the backlog guard`);
  if (r.errors.length) bits.push(`<span class="red">${r.errors.map(esc).join("; ")}</span>`);
  const span = r.until ? `${time(r.at)} – ${time(r.until)}` : time(r.at);
  return `<li><span class="when">${span}</span><span class="what"><span class="kind">${r.trigger}</span>${bits.join(" · ")}</span><span class="ms">${r.ms} ms</span></li>`;
}

function channelHref(c: string) {
  return c.startsWith("UC") ? `https://www.youtube.com/channel/${c}` : `https://www.youtube.com/${c.startsWith("@") ? c : "@" + c}`;
}

/** Paper grain: a soft mottle plus fine fibre, both generated, so there is no image to load. */
const GRAIN = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns='http://www.w3.org/2000/svg' width='320' height='320'>` +
    `<filter id='m'><feTurbulence type='fractalNoise' baseFrequency='.06' numOctaves='3' seed='7' stitchTiles='stitch'/><feColorMatrix type='saturate' values='0'/></filter>` +
    `<filter id='f'><feTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='2' seed='3' stitchTiles='stitch'/><feColorMatrix type='saturate' values='0'/></filter>` +
    `<rect width='100%' height='100%' filter='url(#m)' opacity='.14'/>` +
    `<rect width='100%' height='100%' filter='url(#f)' opacity='.07'/>` +
    `</svg>`,
)}")`;

export async function renderStatus(env: Env): Promise<string> {
  const { runs, posts, dead } = await new State(env.AIRWAVE).getLogs();
  let routes: Route[] = [];
  let configError = "";
  try {
    routes = loadRoutes(env);
  } catch (e) {
    configError = (e as Error).message;
  }
  const dests = new Map(loadDestinations(env).map((d) => [d.id, d]));

  const last = runs[0];
  const lastAt = last ? last.until ?? last.at : undefined;
  const healthy = Boolean(!configError && last && Date.now() - Date.parse(lastAt!) < 15 * 60 * 1000 && !last.errors.length);
  const [word, mark] = configError ? ["Off air", "?"] : !last ? ["Soon", "…"] : healthy ? ["On air", "."] : ["Off air", "?"];
  const next = nextCron();

  const routeRows = routes
    .map((r) => {
      const ds = r.destinations
        .map((id) => {
          const d = dests.get(id);
          const ok = Boolean(d && isConfigured(d, env));
          return `<span class="chip${ok ? "" : " off"}">${ok ? "✓" : "○"} ${esc(d?.type ?? "?")}<span class="dim"> · ${esc(id)}</span></span>`;
        })
        .join("");
      return `<div class="route"><div><b>${esc(r.name)}</b> <span class="dim">watches</span> <a href="${esc(channelHref(r.channel))}" target="_blank" rel="noopener">${esc(r.channel)}</a> <span class="dim">· ${esc(r.template ?? "default")} template</span></div><div class="chips">${ds}</div></div>`;
    })
    .join("");

  // One row per video, listing every destination it reached.
  const byVideo = new Map<string, { p: (typeof posts)[number]; dests: string[] }>();
  for (const p of posts) {
    const g = byVideo.get(p.videoId);
    if (g) g.dests.push(p.dest);
    else byVideo.set(p.videoId, { p, dests: [p.dest] });
  }
  const postRows = [...byVideo.values()]
    .slice(0, 10)
    .map(
      ({ p, dests: ds }) => `
      <li class="post">
        <a class="thumb" href="${esc(p.url)}" target="_blank" rel="noopener"><img src="https://i.ytimg.com/vi/${esc(p.videoId)}/mqdefault.jpg" alt="" loading="lazy"></a>
        <div>
          <a class="title" href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.title)}</a>
          <div class="chips">
            <span class="chip${p.isShort ? " red" : ""}">${p.isShort ? "Short" : "Video"}</span>
            <span class="chip">${p.captionSource === "ai" ? "AI copy" : "template copy"}</span>
            ${ds.map((d) => `<span class="chip">✓ ${esc(d)}</span>`).join("")}
          </div>
          <div class="hint">${time(p.at)}</div>
        </div>
      </li>`,
    )
    .join("");

  const deadRows = dead
    .map((d) => `<li><span class="when">${time(d.at)}</span><span class="what"><b>${esc(d.title)}</b> → ${esc(d.dest)}: <span class="red">${esc(d.error)}</span></span><span></span></li>`)
    .join("");

  const sections: { title: string; hint: string; body: string }[] = [
    {
      title: "Routes",
      hint: "Which channel is watched, and where each upload is announced.",
      body: configError
        ? `<p class="red">Config error: ${esc(configError)}</p>`
        : routes.length
          ? routeRows
          : `<p class="hint">No routes configured.</p>`,
    },
    {
      title: "Recent announcements",
      hint: "Every upload Airwave has posted, and where it landed.",
      body: postRows
        ? `<ul class="posts">${postRows}</ul>`
        : `<p class="hint">Nothing announced yet. The first check only remembers the videos already on the channel, so the next upload is the first one posted.</p>`,
    },
    {
      title: "Run log",
      hint: "A check runs every 5 minutes. Quiet checks are folded into one line.",
      body: runs.length ? `<ul class="log">${runs.slice(0, 12).map(runLine).join("")}</ul>` : `<p class="hint">No runs yet.</p>`,
    },
  ];
  if (dead.length) {
    sections.push({
      title: "Dead letters",
      hint: "Deliveries that failed 5 times. Airwave stopped retrying these.",
      body: `<ul class="log">${deadRows}</ul>`,
    });
  }

  const sectionHtml = sections
    .map(
      (s, i) => `
    <section class="row">
      <span class="num">${String(i + 1).padStart(2, "0")}</span>
      <div>
        <h3>${s.title}</h3>
        <p class="hint">${s.hint}</p>
        <div class="body">${s.body}</div>
      </div>
    </section>`,
    )
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="60">
<meta name="color-scheme" content="light">
<title>Airwave · ${esc(word)}</title>
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><circle cx='8' cy='8' r='6' fill='#d7262b'/></svg>")}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=Courier+Prime:wght@400;700&family=Caveat:wght@500&display=swap" rel="stylesheet">
<style>
  :root {
    --paper: #e4e1de;
    --ink: #161616;
    --soft: #2a2a2a;
    --dim: #6f6b68;
    --rule: #bdb8b3;
    --red: #d7262b;
    --sans: "Plus Jakarta Sans", system-ui, sans-serif;
    --mono: "Courier Prime", ui-monospace, monospace;
    --hand: "Caveat", cursive;
  }
  * { box-sizing: border-box; }
  html { background: var(--paper); }
  body {
    margin: 0; color: var(--ink); font-family: var(--sans);
    background-color: var(--paper); background-image: ${GRAIN}; background-size: 320px 320px;
    -webkit-font-smoothing: antialiased;
  }
  a { color: inherit; text-decoration-thickness: 1px; text-underline-offset: 3px; }

  .corner { position: fixed; top: 0; left: 0; right: 0; display: flex; justify-content: space-between; gap: 16px;
    padding: 12px 14px; font: 700 10.5px/1 var(--mono); letter-spacing: -.01em; z-index: 2; pointer-events: none; }
  .corner span:last-child { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  main { max-width: 666px; margin: 0 auto; padding: 0 16px; }
  .greet { font: 400 11px/1 var(--mono); color: var(--dim); margin: 108px 0 0; }

  h1 { white-space: nowrap; font-weight: 800; font-size: clamp(76px, 18vw, 168px); line-height: .9; letter-spacing: -.06em; margin: clamp(120px, 26vh, 290px) 0 6px -.06em; }
  h1 .mark { color: var(--red); letter-spacing: 0; }
  .tool { font-size: 22px; font-weight: 500; margin: 6px 0 16px; letter-spacing: -.01em; }
  .lede { font-size: clamp(19px, 2.4vw, 23.5px); line-height: 1.4; font-weight: 500; letter-spacing: -.012em; color: var(--soft); margin: 0 0 18px; }

  .meta { font: 400 11px/1.6 var(--mono); color: var(--red); display: flex; flex-wrap: wrap; gap: 4px 20px; margin: 22px 0 30px; }
  .meta b { color: var(--ink); font-weight: 700; margin-left: 4px; }

  .rows { border-top: 1px solid var(--rule); }
  .row { display: grid; grid-template-columns: 52px 1fr; padding: 22px 0 20px; border-bottom: 1px solid var(--rule); }
  .num { font: 700 10.5px/1 var(--mono); color: var(--red); padding-top: 5px; }
  h3 { margin: 0; font-size: 16px; font-weight: 700; letter-spacing: -.01em; }
  .hint { font-size: 12px; color: var(--dim); margin: 6px 0 0; line-height: 1.5; }
  .body { margin-top: 14px; font-size: 14px; }

  .route { display: flex; flex-direction: column; gap: 10px; font-size: 14px; }
  .chips { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 8px; }
  .chip { display: inline-flex; align-items: center; gap: 5px; border: 1px solid #9f9a95; padding: 5px 10px; font-size: 12.5px; font-weight: 600; line-height: 1; background: transparent; }
  .chip.off { border-style: dashed; color: var(--dim); font-weight: 500; }
  .chip.red { border-color: var(--red); color: var(--red); }
  .dim { color: var(--dim); font-weight: 500; }
  .red { color: var(--red); }

  ul { list-style: none; margin: 0; padding: 0; }
  .posts li { display: grid; grid-template-columns: 148px 1fr; gap: 16px; padding: 12px 0; }
  .posts li + li { border-top: 1px dashed var(--rule); }
  .thumb img { width: 148px; aspect-ratio: 16/9; object-fit: cover; display: block; filter: grayscale(.15) contrast(1.02); }
  .posts .title { font-weight: 700; font-size: 14.5px; line-height: 1.35; text-decoration: none; }
  .posts .title:hover { text-decoration: underline; }

  .log li { display: grid; grid-template-columns: auto 1fr auto; gap: 14px; padding: 7px 0; font-size: 13px; align-items: baseline; }
  .log li + li { border-top: 1px dashed var(--rule); }
  .when, .ms { font: 400 11px/1.4 var(--mono); color: var(--dim); white-space: nowrap; }
  .kind { font: 700 10.5px/1 var(--mono); margin-right: 8px; text-transform: lowercase; }

  .note { font: 500 clamp(24px, 3vw, 29px)/1.2 var(--hand); color: var(--red); margin: 30px 0 0; }

  h2 { font-size: 34px; font-weight: 800; letter-spacing: -.045em; margin: 64px 0 24px; }
  .field { margin-bottom: 26px; }
  .field label { display: block; font-size: 13px; font-weight: 700; letter-spacing: -.005em; }
  .field p { font-size: 11.5px; color: var(--dim); margin: 6px 0 0; line-height: 1.5; padding-bottom: 14px; border-bottom: 1px solid #8f8a85; }
  .field code { font: 700 11px var(--mono); color: var(--ink); }

  .btn { display: inline-block; background: var(--ink); color: #f4f2ef; text-decoration: none; font-size: 13px; font-weight: 700; padding: 15px 19px; letter-spacing: -.01em; }
  .btn:hover { background: #000; }
  .btn.ghost { background: transparent; color: var(--ink); border: 1px solid #9f9a95; padding: 14px 18px; margin-left: 8px; }

  footer { text-align: center; font: 400 10px/1 var(--mono); color: var(--dim); padding: 110px 0 40px; }

  @media (max-width: 560px) {
    .corner { position: absolute; }
    .corner span:last-child { max-width: 60%; }
    .row { grid-template-columns: 36px 1fr; }
    .posts li { grid-template-columns: 104px 1fr; gap: 12px; }
    .thumb img { width: 104px; }
    .log li { grid-template-columns: 1fr auto; }
    .log li .what { grid-column: 1 / -1; grid-row: 2; }
    .btn.ghost { margin: 10px 0 0; }
  }
</style>
</head>
<body>
<div class="corner"><span>airwave</span><span>release bot - a studio tool for the moon devs</span></div>
<main>
  <p class="greet">The Moon Devs, this one is for you.</p>

  <h1>${esc(word)}<span class="mark">${mark}</span></h1>
  <p class="tool">The Release Bot.</p>
  <p class="lede">Airwave watches a YouTube channel and announces every new upload on Discord and Telegram, with a line and hashtags written by AI. It runs in the cloud every five minutes, so nobody has to remember to post.</p>
  <p class="lede">This page is its live log.</p>

  <div class="meta">
    <span>Last check<b>${lastAt ? `<span data-rel="${esc(lastAt)}">${esc(lastAt.slice(11, 16))} UTC</span>` : "not yet"}</b></span>
    <span>Next check<b><span data-rel="${next}">${next.slice(11, 16)} UTC</span></b></span>
    <span>Copy<b>${aiEnabled(env) ? "Gemini" : "Template"}</b></span>
    <span>Announced<b>${byVideo.size}</b></span>
    <span>Dead letters<b>${dead.length}</b></span>
  </div>

  <div class="rows">${sectionHtml}</div>

  <p class="note">It posts every upload once. Never twice, never the old ones, and never a broken caption.</p>

  <h2>How it works.</h2>
  <div class="field"><label>Every five minutes</label><p>A Cloudflare cron reads the channel's YouTube RSS feed. No API key and no quota. New uploads show up within about 15 minutes, because YouTube caches the feed.</p></div>
  <div class="field"><label>Never twice</label><p>Uploads are matched by video id, so editing a title doesn't repost it. Each destination keeps its own record, so if Telegram fails and Discord works, only Telegram is retried.</p></div>
  <div class="field"><label>Never spammy</label><p>The first run only remembers what is already there. After an outage it posts at most 5 uploads, oldest first. After 5 failed tries a post becomes a dead letter instead of retrying forever.</p></div>
  <div class="field"><label>Ready to post</label><p>Gemini writes a hook and hashtags using only facts from the title and description. If it is slow, overloaded or returns something invalid, a template caption is used instead.</p></div>

  <a class="btn" href="/health">Health check →</a>${env.REPO_URL ? `<a class="btn ghost" href="${esc(env.REPO_URL)}" target="_blank" rel="noopener">Source on GitHub</a>` : ""}

  <footer>Airwave · Release Bot · Cloudflare Workers + KV · The Moon Devs</footer>
</main>
<script>
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  const rel = (iso) => {
    const s = Math.round((Date.parse(iso) - Date.now()) / 1000), a = Math.abs(s);
    if (a < 60) return rtf.format(s, "second");
    if (a < 3600) return rtf.format(Math.round(s / 60), "minute");
    if (a < 86400) return rtf.format(Math.round(s / 3600), "hour");
    return rtf.format(Math.round(s / 86400), "day");
  };
  for (const el of document.querySelectorAll("[data-rel]")) el.textContent = rel(el.dataset.rel);
  for (const el of document.querySelectorAll("time")) { el.title = el.getAttribute("datetime"); el.textContent = rel(el.getAttribute("datetime")); }
</script>
</body>
</html>`;
}
