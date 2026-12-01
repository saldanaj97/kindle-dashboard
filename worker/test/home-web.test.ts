import { beforeEach, describe, expect, it } from "vitest";
import { env, exports } from "cloudflare:workers";
import { SCREEN_SIZE, isScreenName } from "../src/config";
import { HOME, formatNav, hitTest, parseNav, type NavArea } from "../src/nav";
import { readPngInfo } from "../src/png";
import { loadScreen, loadTiles } from "../src/screens";
import { HEADER_BOTTOM } from "../src/screens/frame";
import { homeNav } from "../src/screens/home";
import { HOME_SCREENS } from "../src/screens/tiles";
import { escapeHtml } from "../src/web";
import {
  DAILY_CHECK_SECRET,
  SUMMARY_SECRET,
  call,
  clearKv,
  dailyCheckExamplePayload,
  ingest,
  summaryExamplePayload,
  tradeExamplePayload,
} from "./helpers";

const fresh = () => new Date().toISOString();
const old = "2026-10-01T10:00:00-04:00";

async function pushAll(asOf: string) {
  expect((await ingest("trade-plans", { ...tradeExamplePayload(), as_of: asOf })).status).toBe(204);
  expect((await ingest("market-summary", { ...summaryExamplePayload(), as_of: asOf }, { secret: SUMMARY_SECRET })).status).toBe(204);
  expect((await ingest("daily-check", { ...dailyCheckExamplePayload(), as_of: asOf }, { secret: DAILY_CHECK_SECRET })).status).toBe(204);
}

/** Every rule a tap map must keep, whatever screen it came from. */
function expectValidNav(areas: NavArea[]) {
  expect(areas.length).toBeGreaterThan(0);
  for (const a of areas) {
    expect(a.target === HOME || isScreenName(a.target)).toBe(true);
    expect(a.x).toBeGreaterThanOrEqual(0);
    expect(a.y).toBeGreaterThanOrEqual(0);
    expect(a.x + a.width).toBeLessThanOrEqual(SCREEN_SIZE.width);
    expect(a.y + a.height).toBeLessThanOrEqual(SCREEN_SIZE.height);
    // About 8.5 mm at 300 ppi: comfortably bigger than a fingertip.
    expect(a.width).toBeGreaterThanOrEqual(100);
    expect(a.height).toBeGreaterThanOrEqual(100);
  }
  for (const [i, a] of areas.entries()) {
    for (const b of areas.slice(i + 1)) {
      const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
      expect(overlap, `${a.target} overlaps ${b.target}`).toBe(false);
    }
  }
}

describe("x-nav format", () => {
  it("round-trips and finds the area under a tap", () => {
    const areas = [
      { target: "trade-plans", x: 48, y: 224, width: 976, height: 359 },
      { target: HOME, x: 0, y: 0, width: 1072, height: 204 },
    ];
    const header = formatNav(areas);
    expect(header).toBe("trade-plans:48,224,976,359;home:0,0,1072,204");
    expect(parseNav(header)).toEqual(areas);
    expect(hitTest(areas, 100, 300)?.target).toBe("trade-plans");
    expect(hitTest(areas, 10, 10)?.target).toBe(HOME);
    expect(hitTest(areas, 10, 1400)).toBeNull();
  });

  it("refuses targets that are not plain screen names", () => {
    expect(() => formatNav([{ target: "../x", x: 0, y: 0, width: 1, height: 1 }])).toThrow();
    expect(() => parseNav("a:1,2,3")).toThrow();
  });
});

describe("GET /screen/home.png", () => {
  beforeEach(clearKv);

  it("renders a full-size PNG whose tap map opens each screen", async () => {
    await pushAll(fresh());
    const res = await call("/screen/home.png");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(readPngInfo(new Uint8Array(await res.arrayBuffer()))).toEqual({ width: 1072, height: 1448, bitDepth: 8, colorType: 0 });
    const areas = parseNav(res.headers.get("x-nav")!);
    expectValidNav(areas);
    expect(areas.map((a) => a.target)).toEqual([...HOME_SCREENS]);
    expect(Number(res.headers.get("x-refresh-seconds"))).toBeGreaterThanOrEqual(60);
  });

  it("is stale when any tile is stale, and when there is no data", async () => {
    expect((await call("/screen/home.png")).headers.get("x-data-stale")).toBe("1");
    await pushAll(old);
    expect((await call("/screen/home.png")).headers.get("x-data-stale")).toBe("1");
  });

  it("keeps the tap map valid for any tile count", () => {
    for (let n = 1; n <= 6; n++) expectValidNav(homeNav(HOME_SCREENS.slice(0, Math.min(n, 3)).map((screen) => ({ screen }))));
  });
});

describe("x-nav on full screens", () => {
  beforeEach(clearKv);

  it.each(HOME_SCREENS)("%s: the header goes back to Home", async (name) => {
    const res = await call(`/screen/${name}.png`);
    const areas = parseNav(res.headers.get("x-nav")!);
    expectValidNav(areas);
    expect(areas).toEqual([{ target: HOME, x: 0, y: 0, width: SCREEN_SIZE.width, height: HEADER_BOTTOM }]);
  });
});

describe("tiles", () => {
  beforeEach(clearKv);

  it("agree with their screen about freshness", async () => {
    await pushAll(old);
    const now = new Date();
    const tiles = await loadTiles(env, now);
    for (const tile of tiles) {
      const screen = await loadScreen(tile.screen, env, now);
      expect(tile.freshness).toEqual(screen.freshness);
      expect(tile.asOf).toBe(screen.asOf);
      expect(tile.freshness.stale).toBe(true);
    }
  });

  it("summarize each screen", async () => {
    await pushAll(fresh());
    const [trades, summary, check] = await loadTiles(env, new Date());
    expect(trades!.status).toBe("2 open · 2 watching");
    expect(trades!.lines[0]).toMatch(/^Closest to stop: GLOBX /);
    expect(summary!.status).toBe("Pre-market");
    expect(summary!.lines).toEqual(["Futures flat ahead of jobs data", "SPX +0.12% · NDX -0.08% · RUT +0.31%"]);
    expect(check!.status).toBe("NEEDS YOU");
    expect(check!.lines[1]).toBe("Decide: Merge two near-duplicate notes about the reading list?");
  });

  it("raise the alarm for a stop hit and a failed run", async () => {
    const trades = tradeExamplePayload();
    (trades.plans as { last: number }[])[0]!.last = 50; // ACME long, stop 50.90
    expect((await ingest("trade-plans", { ...trades, as_of: fresh() })).status).toBe(204);
    const failed = { ...dailyCheckExamplePayload(), as_of: fresh(), status: "failed", error: "Notion timed out" };
    expect((await ingest("daily-check", failed, { secret: DAILY_CHECK_SECRET })).status).toBe(204);
    const [t, , c] = await loadTiles(env, new Date());
    expect(t!).toMatchObject({ status: "STOP HIT · ACME", alarm: true });
    expect(c!).toMatchObject({ status: "RUN FAILED", alarm: true });
    expect(c!.lines[1]).toBe("Notion timed out");
  });

  it("say when there is no data", async () => {
    for (const tile of await loadTiles(env, new Date())) {
      expect(tile.status).toBe("No data yet");
      expect(tile.freshness.stale).toBe(true);
    }
  });
});

describe("web app", () => {
  beforeEach(clearKv);

  it("serves Home with a link per screen and the tiles' data", async () => {
    await pushAll(fresh());
    for (const path of ["/app", "/app/"]) {
      const res = await call(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
      const html = await res.text();
      for (const s of HOME_SCREENS) expect(html).toContain(`href="/app/${s}"`);
      expect(html).toContain("2 open · 2 watching");
      expect(html).toContain("Futures flat ahead of jobs data");
      expect(html).not.toContain("<script");
      expect(html).not.toContain("<form");
    }
  });

  it("shows STALE with its reason on stale tiles", async () => {
    await pushAll(old);
    const html = await (await call("/app")).text();
    expect(html).toContain("STALE: ");
    // Rule 5: the data time stays visible next to the stale reason.
    expect(html).toContain("Data as of ");
  });

  it("escapes everything a producer sends", async () => {
    const evil = '<script>alert("x")</script>';
    const body = { ...summaryExamplePayload(), as_of: fresh(), headline: evil };
    expect((await ingest("market-summary", body, { secret: SUMMARY_SECRET })).status).toBe(204);
    const html = await (await call("/app")).text();
    expect(html).not.toContain(evil);
    expect(html).toContain(escapeHtml(evil));
  });

  it("serves a screen page and the same PNG the Kindle gets", async () => {
    await pushAll(fresh());
    const page = await call("/app/trade-plans");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('src="/app/trade-plans.png"');
    expect(html).toContain("Data as of ");
    const png = await call("/app/trade-plans.png");
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(readPngInfo(new Uint8Array(await png.arrayBuffer())).width).toBe(1072);
    expect((await call("/app/home.png")).headers.get("content-type")).toBe("image/png");
  });

  it("answers 404 for unknown pages, 405 for anything but GET and HEAD", async () => {
    for (const path of ["/app/nope", "/app/nope.png", "/app/trade-plans/x", "/app/home"]) {
      expect((await call(path)).status, path).toBe(404);
    }
    expect((await call("/app", { method: "POST" })).status).toBe(405);
    const head = await call("/app", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("is behind Access: 403 without a valid JWT on a real hostname, even for unknown paths", async () => {
    for (const path of ["/app", "/app/trade-plans", "/app/trade-plans.png", "/app/nope", "/screen/home.png"]) {
      const res = await exports.default.fetch(new Request(`https://dashboard.example.com${path}`));
      expect(res.status, path).toBe(403);
    }
  });
});
