import { SCREENS, type ScreenName } from "../config";
import type { Freshness } from "../freshness";
import { STATUS_LABEL, type DailyCheckPayload } from "./daily-check";
import type { LoadedScreen } from "./index";
import { sessionLabel, signed, type MarketSummaryPayload } from "./market-summary";
import { distanceLabel, money, planMetrics, price, type TradePlansPayload } from "./trade-plans";

// A tile is one screen's state at a glance: what Home shows on the Kindle and
// what the web app shows in the browser. Plain data, so both renderers share
// it, and built from the same LoadedScreen as the full screen, so a tile and
// its screen always agree about freshness.

export interface Tile {
  screen: ScreenName;
  title: string;
  /** One large line: the state at a glance. */
  status: string;
  /** Show the status inverted: something needs attention now (stop hit, failed run). */
  alarm: boolean;
  /** Up to two supporting lines. */
  lines: string[];
  asOf: string | undefined;
  freshness: Freshness;
}

/** The screens Home links to, top to bottom. */
export const HOME_SCREENS = ["trade-plans", "market-summary", "daily-check"] as const satisfies readonly ScreenName[];

function tradePlansTile(p: TradePlansPayload | null): Pick<Tile, "status" | "alarm" | "lines"> {
  if (!p) return { status: "No data yet", alarm: false, lines: ["Waiting for the trading producer"] };
  if (p.plans.length === 0) return { status: "No trade plans", alarm: false, lines: [] };
  const currency = p.currency ?? "USD";
  const open = p.plans.filter((x) => x.status === "open");
  const counts = `${open.length} open · ${p.plans.length - open.length} watching`;
  const risk = `Open risk ${money(open.reduce((sum, x) => sum + planMetrics(x).maxLoss, 0), currency)}`;
  const hit = open.filter((x) => distanceLabel(x, planMetrics(x)).alarm).map((x) => x.symbol);
  if (hit.length > 0) {
    const who = hit.length === 1 ? hit[0]! : `${hit[0]!} +${hit.length - 1} more`;
    return { status: `STOP HIT · ${who}`, alarm: true, lines: [counts, risk] };
  }
  if (open.length === 0) return { status: counts, alarm: false, lines: [risk] };
  // The open position closest to its stop, by percent.
  const closest = open
    .map((x) => ({ x, m: planMetrics(x) }))
    .sort((a, b) => a.m.distanceToStopPct - b.m.distanceToStopPct)[0]!;
  return {
    status: counts,
    alarm: false,
    lines: [
      `Closest to stop: ${closest.x.symbol} ${price(closest.m.distanceToStop)} (${closest.m.distanceToStopPct.toFixed(1)}%)`,
      risk,
    ],
  };
}

function marketSummaryTile(p: MarketSummaryPayload | null): Pick<Tile, "status" | "alarm" | "lines"> {
  if (!p) return { status: "No data yet", alarm: false, lines: ["Waiting for the summary agent"] };
  const lines = [p.headline];
  if (p.indices?.length) lines.push(p.indices.map((i) => `${i.symbol} ${signed(i.change_pct)}`).join(" · "));
  return { status: sessionLabel(p.session), alarm: false, lines };
}

function dailyCheckTile(p: DailyCheckPayload | null): Pick<Tile, "status" | "alarm" | "lines"> {
  if (!p) return { status: "No data yet", alarm: false, lines: ["Waiting for the first daily check"] };
  const lines = [p.headline];
  if (p.status === "failed" && p.error) lines.push(p.error);
  else {
    // The headline already gives the count; show the first item itself.
    const first = p.needs_decision?.[0];
    lines.push(first ? `Decide: ${first}` : "Nothing needs your decision");
  }
  return { status: STATUS_LABEL[p.status], alarm: p.status === "failed", lines };
}

export function tileFor(loaded: LoadedScreen): Tile {
  const base = { screen: loaded.name, title: SCREENS[loaded.name].title, asOf: loaded.asOf, freshness: loaded.freshness };
  switch (loaded.name) {
    case "trade-plans":
      return { ...base, ...tradePlansTile(loaded.payload as TradePlansPayload | null) };
    case "market-summary":
      return { ...base, ...marketSummaryTile(loaded.payload as MarketSummaryPayload | null) };
    case "daily-check":
      return { ...base, ...dailyCheckTile(loaded.payload as DailyCheckPayload | null) };
  }
}
