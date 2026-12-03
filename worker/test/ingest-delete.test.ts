import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  DAILY_CHECK_SECRET,
  SUMMARY_SECRET,
  TRADING_SECRET,
  call,
  clearKv,
  dailyCheckExamplePayload,
  ingest,
  summaryExamplePayload,
  tradeExamplePayload,
} from "./helpers";

const stored = (source: string) => env.DASHBOARD_KV.get(`latest:${source}`, "json");
const del = (source: string, opts: { secret?: string | null; auth?: string; contentType?: string; body?: string } = {}) => {
  const headers: Record<string, string> = {};
  if (opts.contentType) headers["content-type"] = opts.contentType;
  if (opts.auth !== undefined) headers.authorization = opts.auth;
  else if (opts.secret !== null) headers.authorization = `Bearer ${opts.secret ?? TRADING_SECRET}`;
  return call(`/ingest/${source}`, { method: "DELETE", headers, body: opts.body });
};
const seed = async () => {
  expect((await ingest("trade-plans", tradeExamplePayload())).status).toBe(204);
  expect((await ingest("market-summary", summaryExamplePayload(), { secret: SUMMARY_SECRET })).status).toBe(204);
  expect((await ingest("daily-check", dailyCheckExamplePayload(), { secret: DAILY_CHECK_SECRET })).status).toBe(204);
};

describe("DELETE /ingest/<source>", () => {
  beforeEach(clearKv);

  it("clears the stored payload and answers 204 with no body", async () => {
    await seed();
    const res = await del("trade-plans");
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await stored("trade-plans")).toBeNull();
  });

  it("answers 204 when nothing is stored", async () => {
    expect((await del("trade-plans")).status).toBe(204);
  });

  it("leaves the other sources untouched", async () => {
    await seed();
    const summary = await stored("market-summary");
    const check = await stored("daily-check");
    expect((await del("trade-plans")).status).toBe(204);
    expect(await stored("market-summary")).toEqual(summary);
    expect(await stored("daily-check")).toEqual(check);
  });

  it.each([
    ["missing secret", { secret: null }],
    ["wrong secret", { secret: "nope" }],
    ["malformed Authorization", { auth: `Basic ${btoa("a:b")}` }],
    ["another producer's secret", { secret: SUMMARY_SECRET }],
  ])("answers 401 and keeps the payload: %s", async (_name, opts) => {
    await seed();
    const before = await stored("trade-plans");
    const res = await del("trade-plans", opts);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
    expect(await stored("trade-plans")).toEqual(before);
  });

  it("does not let the trading secret clear market-summary or daily-check", async () => {
    await seed();
    for (const source of ["market-summary", "daily-check"]) {
      expect((await del(source)).status).toBe(401);
      expect(await stored(source)).not.toBeNull();
    }
  });

  it("answers 404 for an unknown source", async () => {
    const res = await del("nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "unknown source" });
  });

  it("checks the secret before the body and ignores the body and content type", async () => {
    await seed();
    const junk = { contentType: "text/plain", body: "{not json" };
    expect((await del("trade-plans", { ...junk, secret: "nope" })).status).toBe(401);
    expect(await stored("trade-plans")).not.toBeNull();
    expect((await del("trade-plans", junk)).status).toBe(204);
    expect(await stored("trade-plans")).toBeNull();
  });

  it("answers 405 with allow POST, DELETE for other methods", async () => {
    for (const method of ["GET", "PUT"]) {
      const res = await call("/ingest/trade-plans", { method, headers: { authorization: `Bearer ${TRADING_SECRET}` } });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST, DELETE");
    }
  });

  it("puts the screen, Home tile and web app back to no data, and a later POST shows again", async () => {
    await seed();
    expect((await del("trade-plans")).status).toBe(204);

    const png = await call("/screen/trade-plans.png");
    expect(png.headers.get("x-data-stale")).toBe("1");
    expect(png.headers.get("x-data-as-of")).toBeNull();
    expect(await (await call("/app")).text()).toContain("No data yet");
    expect(await (await call("/app/trade-plans")).text()).toContain("No data received yet");

    const body = { ...tradeExamplePayload(), as_of: "2026-10-01T10:00:00-04:00" };
    expect((await ingest("trade-plans", body)).status).toBe(204);
    const again = await call("/screen/trade-plans.png");
    expect(again.headers.get("x-data-as-of")).toBe(body.as_of);
  });

  it("is not available on the screen and app routes", async () => {
    await seed();
    for (const path of ["/screen/trade-plans.png", "/app", "/app/trade-plans"]) {
      expect((await call(path, { method: "DELETE" })).status).toBe(405);
    }
    expect(await stored("trade-plans")).not.toBeNull();
  });
});
