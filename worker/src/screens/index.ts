import { SCREENS, maxAgeFor, type ScreenConfig, type ScreenName } from "../config";
import { evaluateFreshness, evaluateWeekdayFreshness, type Freshness, type MarketStatus } from "../freshness";
import { renderPng, type Child } from "../render";
import { getLatest } from "../store";
import { dailyCheckBody, type DailyCheckPayload } from "./daily-check";
import { frame } from "./frame";
import { marketSummaryBody, type MarketSummaryPayload } from "./market-summary";
import { tradePlansBody, type TradePlansPayload } from "./trade-plans";

interface Payloads {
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
}

export async function renderScreen(name: ScreenName, env: Env, now: Date): Promise<RenderedScreen> {
  const screen: ScreenConfig = SCREENS[name];
  const stored = await getLatest<Payloads[typeof name] & { as_of: string; market_status?: MarketStatus }>(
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
  return { png, asOf, freshness };
}
