import { SCREENS, maxAgeFor, type ScreenConfig, type ScreenName } from "../config";
import { evaluateFreshness, evaluateWeekdayFreshness, type Freshness, type MarketStatus } from "../freshness";
import { renderPng, type Child } from "../render";
import { getLatest } from "../store";
import { dailyCheckBody, type DailyCheckPayload } from "./daily-check";
import { detailNav, frame } from "./frame";
import { homeNav, renderHome } from "./home";
import { HOME_SCREENS, tileFor, type Tile } from "./tiles";
import type { NavArea } from "../nav";
import { marketSummaryBody, type MarketSummaryPayload } from "./market-summary";
import { tradePlansBody, type TradePlansPayload } from "./trade-plans";

export interface Payloads {
  "trade-plans": TradePlansPayload;
  "market-summary": MarketSummaryPayload;
  "daily-check": DailyCheckPayload;
}

const BODIES: { [K in ScreenName]: (p: Payloads[K] | null, bannerShown: boolean) => Child } = {
  "trade-plans": tradePlansBody,
  "market-summary": marketSummaryBody,
  "daily-check": dailyCheckBody,
};

export interface RenderedScreen {
  png: Uint8Array;
  asOf: string | undefined;
  freshness: Freshness;
  /** Tap areas, sent to the Kindle as the x-nav header. */
  nav: NavArea[];
}

/** A screen's latest payload and its freshness: the one place both are worked out. */
export interface LoadedScreen<N extends ScreenName = ScreenName> {
  name: N;
  payload: Payloads[N] | null;
  asOf: string | undefined;
  freshness: Freshness;
}

/**
 * Reads a screen's payload and judges its freshness. Detail screens, Home
 * tiles and the web app all use this, so a tile can never disagree with its
 * screen about STALE (standing rule 5).
 */
export async function loadScreen<N extends ScreenName>(name: N, env: Env, now: Date): Promise<LoadedScreen<N>> {
  const screen: ScreenConfig = SCREENS[name];
  const stored = await getLatest<Payloads[N] & { as_of: string; market_status?: MarketStatus }>(
    env.DASHBOARD_KV,
    screen.source,
  );
  const payload = stored?.payload ?? null;
  const asOf = payload?.as_of;
  const freshness = screen.schedule
    ? evaluateWeekdayFreshness({ asOf, now, schedule: screen.schedule })
    : evaluateFreshness({
        asOf,
        now,
        maxAgeSeconds: maxAgeFor(name, payload as { session?: unknown } | null),
        marketStatus: payload?.market_status,
      });
  return { name, payload, asOf, freshness };
}

export async function renderScreen(name: ScreenName, env: Env, now: Date): Promise<RenderedScreen> {
  const screen: ScreenConfig = SCREENS[name];
  const { payload, asOf, freshness } = await loadScreen(name, env, now);
  const body = (BODIES[name] as (p: unknown, bannerShown: boolean) => Child)(payload, freshness.stale);
  const png = await renderPng(
    frame({
      title: screen.title,
      asOf,
      freshness,
      now,
      timeZone: env.DISPLAY_TZ,
      marketNotice: screen.marketNotice,
      body,
    }),
  );
  return { png, asOf, freshness, nav: detailNav() };
}

/** Home's tiles, one per screen, from the same loader as the screens themselves. */
export async function loadTiles(env: Env, now: Date): Promise<Tile[]> {
  const loaded = await Promise.all(HOME_SCREENS.map((name) => loadScreen(name, env, now)));
  return loaded.map(tileFor);
}

export interface RenderedHome {
  png: Uint8Array;
  /** True when any tile is stale. */
  stale: boolean;
  nav: NavArea[];
}

export async function renderHomeScreen(env: Env, now: Date): Promise<RenderedHome> {
  const tiles = await loadTiles(env, now);
  const png = await renderHome({ tiles, now, timeZone: env.DISPLAY_TZ });
  return { png, stale: tiles.some((t) => t.freshness.stale), nav: homeNav(tiles) };
}
