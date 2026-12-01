import { SCREENS, type ScreenName } from "./config";
import { describeClosed, describeReason, formatDuration, regularSessionStatus, type Freshness } from "./freshness";
import { ageSuffix, formatTime } from "./screens/frame";
import { HOME_SCREENS, type Tile } from "./screens/tiles";

// The web app: the same tiles and screens as the Kindle, for a phone or
// laptop. Read-only like the Kindle: GET pages and images only, no forms, no
// scripts. Every string a producer sent is escaped before it reaches HTML.

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const CSS = `
:root { color-scheme: light dark; --fg: #111; --bg: #fafafa; --card: #fff; --line: #111; --muted: #555; }
@media (prefers-color-scheme: dark) { :root { --fg: #eee; --bg: #111; --card: #1a1a1a; --line: #ddd; --muted: #aaa; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 17px/1.4 "Atkinson Hyperlegible", system-ui, -apple-system, sans-serif; }
header { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px 16px; padding: 16px 20px 12px; border-bottom: 4px solid var(--line); }
header h1 { margin: 0; font-size: 26px; letter-spacing: .02em; text-transform: uppercase; }
header .when { color: var(--muted); font-weight: 700; }
nav { display: flex; flex-wrap: wrap; gap: 8px; padding: 12px 20px; }
nav a { color: var(--fg); text-decoration: none; font-weight: 700; padding: 6px 12px; border: 2px solid var(--line); border-radius: 6px; }
nav a[aria-current="page"] { background: var(--fg); color: var(--bg); }
main { padding: 8px 20px 32px; max-width: 1100px; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 16px; }
.tile { display: flex; flex-direction: column; gap: 6px; padding: 16px 18px; background: var(--card); color: var(--fg); text-decoration: none; border: 3px solid var(--line); border-radius: 8px; min-height: 200px; }
.tile:hover, .tile:focus-visible { outline: 3px solid var(--line); outline-offset: 2px; }
.tile .top { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.tile h2 { margin: 0; font-size: 18px; text-transform: uppercase; letter-spacing: .03em; }
.tile .status { font-size: 28px; font-weight: 700; line-height: 1.15; }
.tile .line { overflow-wrap: anywhere; }
.tile .foot { margin-top: auto; padding-top: 4px; }
.tile .asof { padding-top: 4px; font-size: 14px; font-weight: 700; color: var(--muted); }
.badge { font-size: 14px; font-weight: 700; padding: 2px 8px; border: 2px solid var(--line); border-radius: 4px; white-space: nowrap; }
.stale, .alarm { background: var(--fg); color: var(--bg); padding: 0 6px; border-radius: 4px; }
.banner { margin: 0 0 16px; padding: 12px 16px; background: var(--fg); color: var(--bg); font-weight: 700; border-radius: 6px; }
.meta { margin: 0 0 12px; font-weight: 700; color: var(--muted); }
.shot { display: block; width: 100%; max-width: 536px; height: auto; border: 3px solid var(--line); background: #fff; }
footer { padding: 0 20px 24px; color: var(--muted); font-size: 14px; }
`;

interface PageInput {
  title: string;
  current: ScreenName | "home";
  now: Date;
  timeZone: string;
  refreshSeconds: number;
  body: string;
}

function page({ title, current, now, timeZone, refreshSeconds, body }: PageInput): string {
  const links = [
    `<a href="/app"${current === "home" ? ' aria-current="page"' : ""}>Home</a>`,
    ...HOME_SCREENS.map(
      (s) => `<a href="/app/${s}"${current === s ? ' aria-current="page"' : ""}>${escapeHtml(SCREENS[s].title)}</a>`,
    ),
  ].join("");
  const session = regularSessionStatus(now);
  const market = session === "open" ? "Market open" : `Market closed (${describeClosed(session)})`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="${refreshSeconds}">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)} · Dashboard</title>
<style>${CSS}</style>
</head>
<body>
<header><h1>${escapeHtml(title)}</h1><span class="when">${escapeHtml(formatTime(now.toISOString(), timeZone))} · ${market}</span></header>
<nav aria-label="Screens">${links}</nav>
<main>
${body}
</main>
<footer>Display only. Refreshes every ${escapeHtml(formatDuration(refreshSeconds))}.</footer>
</body>
</html>
`;
}

function dataLine(asOf: string | undefined, freshness: Freshness, timeZone: string): string {
  return `Data as of ${formatTime(asOf, timeZone)}${ageSuffix(freshness)}`;
}

function staleText(freshness: Freshness): string | null {
  const reason = freshness.reasons[0];
  return freshness.stale && reason ? `STALE: ${describeReason(reason)}` : null;
}

function tileHtml(tile: Tile, timeZone: string): string {
  const stale = staleText(tile.freshness);
  const status = tile.alarm
    ? `<span class="alarm">${escapeHtml(tile.status)}</span>`
    : escapeHtml(tile.status);
  return `<a class="tile" href="/app/${tile.screen}">
<div class="top"><h2>${escapeHtml(tile.title)}</h2>${tile.freshness.stale ? '<span class="badge stale">STALE</span>' : ""}</div>
<div class="status">${status}</div>
${tile.lines
  .slice(0, 2)
  .map((l) => `<div class="line">${escapeHtml(l)}</div>`)
  .join("\n")}
<div class="foot">
${stale ? `<div class="asof"><span class="stale">${escapeHtml(stale)}</span></div>` : ""}
<div class="asof">${escapeHtml(dataLine(tile.asOf, tile.freshness, timeZone))}</div>
</div>
</a>`;
}

export function homePage(tiles: Tile[], now: Date, timeZone: string, refreshSeconds: number): string {
  return page({
    title: "Dashboard",
    current: "home",
    now,
    timeZone,
    refreshSeconds,
    body: `<div class="grid">\n${tiles.map((t) => tileHtml(t, timeZone)).join("\n")}\n</div>`,
  });
}

export interface ScreenPageInput {
  name: ScreenName;
  asOf: string | undefined;
  freshness: Freshness;
  now: Date;
  timeZone: string;
  refreshSeconds: number;
}

/** A screen exactly as the Kindle shows it, with its data time and stale reason as text. */
export function screenPage({ name, asOf, freshness, now, timeZone, refreshSeconds }: ScreenPageInput): string {
  const title = SCREENS[name].title;
  const stale = staleText(freshness);
  const body = [
    stale ? `<p class="banner">${escapeHtml(stale)}</p>` : "",
    `<p class="meta">${escapeHtml(dataLine(asOf, freshness, timeZone))}</p>`,
    `<img class="shot" src="/app/${name}.png" width="1072" height="1448" alt="${escapeHtml(title)} screen as the Kindle shows it">`,
  ].join("\n");
  return page({ title, current: name, now, timeZone, refreshSeconds, body });
}

export const HTML_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  // No scripts, no outside resources, no forms, no framing.
  "content-security-policy":
    "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
} as const;
