/** Per-route announcement styles, picked with "template" in ROUTES. */
export interface Template {
  emoji: string;
  video: string;
  short: string;
}

export const TEMPLATES: Record<string, Template> = {
  default: { emoji: "🎬", video: "New video", short: "New Short" },
  music: { emoji: "🎵", video: "New release", short: "New Short" },
  film: { emoji: "🎞️", video: "New film", short: "New Short" },
  trailer: { emoji: "🍿", video: "New trailer", short: "New teaser" },
};

export function template(name?: string): Template {
  return TEMPLATES[name ?? "default"] ?? TEMPLATES.default;
}

export function label(name: string | undefined, isShort: boolean): string {
  const t = template(name);
  return `${t.emoji} ${isShort ? t.short : t.video}`;
}

/** Cut to `max` characters on a word boundary when possible, adding "…". */
export function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  if (max <= 1) return "…".slice(0, max);
  const cut = s.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return (space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd() + "…";
}
