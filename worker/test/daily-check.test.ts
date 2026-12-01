import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { SCREENS } from "../src/config";
import { evaluateWeekdayFreshness, lastDueRun, zonedInstant } from "../src/freshness";
import { readPngInfo } from "../src/png";
import { renderScreen } from "../src/screens";
import { dailyCheckLayout, type DailyCheckPayload } from "../src/screens/daily-check";
import { validatePayload } from "../src/validate";
import dailyCheckMax from "./fixtures/daily-check-max.json";
import {
  DAILY_CHECK_SECRET,
  SUMMARY_SECRET,
  TRADING_SECRET,
  clearKv,
  dailyCheckExamplePayload,
  ingest,
  tradeExamplePayload,
} from "./helpers";

const schedule = SCREENS["daily-check"].schedule;
const fresh = (asOf: string, now: string) => evaluateWeekdayFreshness({ asOf, now: new Date(now), schedule });

describe("daily-check contract", () => {
  const check = (mutate: (p: Record<string, unknown>) => void) => {
    const p = dailyCheckExamplePayload();
    mutate(p);
    return validatePayload("daily-check", p);
  };

  it("accepts the example and the max fixture", () => {
    expect(validatePayload("daily-check", dailyCheckExamplePayload()).errors).toEqual([]);
    expect(validatePayload("daily-check", structuredClone(dailyCheckMax)).errors).toEqual([]);
  });

  it("requires an error with status failed", () => {
    expect(check((p) => (p.status = "failed")).valid).toBe(false);
    expect(check((p) => Object.assign(p, { status: "failed", error: "Search timed out" })).valid).toBe(true);
  });

  it("rejects an error without status failed", () => {
    expect(check((p) => (p.error = "Search timed out")).valid).toBe(false);
  });

  it("rejects a missing as_of, an unknown status and unknown fields", () => {
    expect(check((p) => delete p.as_of).valid).toBe(false);
    expect(check((p) => (p.status = "maybe")).valid).toBe(false);
    expect(check((p) => (p.surprise = 1)).valid).toBe(false);
    expect(check((p) => ((p.memory as Record<string, unknown>).deleted = 1)).valid).toBe(false);
  });

  it("rejects more items than the contract allows", () => {
    expect(check((p) => (p.done = Array.from({ length: 11 }, (_, i) => `item ${i}`))).valid).toBe(false);
  });
});

describe("daily-check ingest", () => {
  beforeEach(clearKv);

  it("accepts the daily-check secret", async () => {
    expect((await ingest("daily-check", dailyCheckExamplePayload(), { secret: DAILY_CHECK_SECRET })).status).toBe(204);
  });

  it("rejects the other producers' secrets", async () => {
    expect((await ingest("daily-check", dailyCheckExamplePayload(), { secret: TRADING_SECRET })).status).toBe(401);
    expect((await ingest("daily-check", dailyCheckExamplePayload(), { secret: SUMMARY_SECRET })).status).toBe(401);
  });

  it("does not let the daily-check secret write trade plans", async () => {
    expect((await ingest("trade-plans", tradeExamplePayload(), { secret: DAILY_CHECK_SECRET })).status).toBe(401);
  });
});

describe("zonedInstant", () => {
  it("handles both sides of the November DST change in Chicago", () => {
    // Fri 2026-10-30 is CDT (UTC-5); Mon 2026-11-02 is CST (UTC-6).
    expect(zonedInstant("America/Chicago", 2026, 10, 30, 9 * 60).toISOString()).toBe("2026-10-30T14:00:00.000Z");
    expect(zonedInstant("America/Chicago", 2026, 11, 2, 9 * 60).toISOString()).toBe("2026-11-02T15:00:00.000Z");
    expect(zonedInstant("America/Chicago", 2026, 11, 2, 0).toISOString()).toBe("2026-11-02T06:00:00.000Z");
  });

  it("handles the March DST change", () => {
    // Sun 2027-03-14 springs forward; Mon 2027-03-15 is CDT.
    expect(zonedInstant("America/Chicago", 2027, 3, 15, 9 * 60).toISOString()).toBe("2027-03-15T14:00:00.000Z");
  });
});

describe("lastDueRun", () => {
  it("is the same weekday once 09:00 Central has passed", () => {
    // Tue 2026-11-24 09:30 CST.
    expect(lastDueRun(new Date("2026-11-24T15:30:00Z"), schedule).due.toISOString()).toBe("2026-11-24T15:00:00.000Z");
  });

  it("is the previous weekday before 09:00 Central", () => {
    // Tue 2026-11-24 08:30 CST -> Mon's run.
    expect(lastDueRun(new Date("2026-11-24T14:30:00Z"), schedule).due.toISOString()).toBe("2026-11-23T15:00:00.000Z");
  });

  it("is Friday over the weekend and before 09:00 on Monday", () => {
    expect(lastDueRun(new Date("2026-11-21T18:00:00Z"), schedule).due.toISOString()).toBe("2026-11-20T15:00:00.000Z");
    expect(lastDueRun(new Date("2026-11-23T14:00:00Z"), schedule).due.toISOString()).toBe("2026-11-20T15:00:00.000Z");
  });
});

describe("evaluateWeekdayFreshness", () => {
  it("is fresh after today's run lands", () => {
    // Run finished Tue 08:01 CST; now Tue 13:00 CST.
    const f = fresh("2026-11-24T08:01:00-06:00", "2026-11-24T19:00:00Z");
    expect(f.stale).toBe(false);
    expect(f.reasons).toEqual([]);
  });

  it("keeps yesterday's run fresh until today's is due", () => {
    // Mon's run; now Tue 08:59 CST.
    expect(fresh("2026-11-23T08:01:00-06:00", "2026-11-24T14:59:00Z").stale).toBe(false);
  });

  it("goes stale at 09:00 Central when today's run has not landed", () => {
    // Mon's run; now Tue 09:00 CST.
    const f = fresh("2026-11-23T08:01:00-06:00", "2026-11-24T15:00:00Z");
    expect(f.stale).toBe(true);
    expect(f.reasons).toEqual([{ kind: "missed-run", dueLabel: "Tue 9:00 AM CST" }]);
  });

  it("keeps Friday's run fresh all weekend and until Monday 09:00", () => {
    const friday = "2026-11-20T08:01:00-06:00";
    expect(fresh(friday, "2026-11-22T18:00:00Z").stale).toBe(false);
    expect(fresh(friday, "2026-11-23T14:59:00Z").stale).toBe(false);
    expect(fresh(friday, "2026-11-23T15:01:00Z").stale).toBe(true);
  });

  it("flags a missed Friday run over the weekend", () => {
    // Thursday's run; now Saturday.
    const f = fresh("2026-11-19T08:01:00-06:00", "2026-11-21T18:00:00Z");
    expect(f.reasons).toEqual([{ kind: "missed-run", dueLabel: "Fri 9:00 AM CST" }]);
  });

  it("reports no data, unreadable and future times", () => {
    const now = new Date("2026-11-24T19:00:00Z");
    expect(evaluateWeekdayFreshness({ asOf: undefined, now, schedule }).reasons).toEqual([{ kind: "no-data" }]);
    expect(evaluateWeekdayFreshness({ asOf: "soon", now, schedule }).reasons).toEqual([{ kind: "bad-time" }]);
    expect(fresh("2026-11-24T20:00:00Z", "2026-11-24T19:00:00Z").reasons.map((r) => r.kind)).toEqual(["future"]);
  });

  it("reports the market state for the x-market-open header", () => {
    expect(fresh("2026-11-24T08:01:00-06:00", "2026-11-24T19:00:00Z").marketClosed).toBeNull();
    expect(fresh("2026-11-20T08:01:00-06:00", "2026-11-21T18:00:00Z").marketClosed).toBe("weekend");
  });
});

describe("daily-check screen", () => {
  beforeEach(clearKv);

  it("renders fresh data without a banner", async () => {
    const body = { ...dailyCheckExamplePayload(), as_of: "2026-11-24T08:01:00-06:00" };
    expect((await ingest("daily-check", body, { secret: DAILY_CHECK_SECRET })).status).toBe(204);
    const r = await renderScreen("daily-check", env, new Date("2026-11-24T19:00:00Z"));
    expect(r.freshness.stale).toBe(false);
    expect(readPngInfo(r.png)).toEqual({ width: 1072, height: 1448, bitDepth: 8, colorType: 0 });
  });

  it("treats a failed run as today's data, not as stale", async () => {
    const body = { ...dailyCheckExamplePayload(), as_of: "2026-11-24T08:05:00-06:00", status: "failed", error: "Search timed out" };
    expect((await ingest("daily-check", body, { secret: DAILY_CHECK_SECRET })).status).toBe(204);
    const r = await renderScreen("daily-check", env, new Date("2026-11-24T19:00:00Z"));
    expect(r.freshness.stale).toBe(false);
  });

  it.each([false, true])("renders the max fixture (banner %s)", async (banner) => {
    const now = new Date("2026-11-18T19:00:00Z"); // Wed, same day as the fixture's as_of
    const asOf = banner ? "2026-11-10T08:01:00-06:00" : dailyCheckMax.as_of;
    expect((await ingest("daily-check", { ...dailyCheckMax, as_of: asOf }, { secret: DAILY_CHECK_SECRET })).status).toBe(204);
    const r = await renderScreen("daily-check", env, now);
    expect(r.freshness.stale).toBe(banner);
    expect(readPngInfo(r.png)).toEqual({ width: 1072, height: 1448, bitDepth: 8, colorType: 0 });
  });
});

describe("dailyCheckLayout", () => {
  const max = dailyCheckMax as DailyCheckPayload;

  it.each([false, true])("keeps every section on screen with the max fixture (banner %s)", (banner) => {
    const layout = dailyCheckLayout(max, banner);
    expect(layout.sections.map((s) => s.key)).toEqual(["needs_decision", "open_setup", "done"]);
    for (const s of layout.sections) expect(s.shown + s.hidden).toBe(10);
    expect(layout.sections[0]!.shown).toBeGreaterThan(0);
  });

  it("shows everything from the example", () => {
    const layout = dailyCheckLayout(dailyCheckExamplePayload() as unknown as DailyCheckPayload, false);
    expect(layout.sections.every((s) => s.hidden === 0)).toBe(true);
  });

  it("always shows the decision section, and only non-empty others", () => {
    const layout = dailyCheckLayout({ schema_version: 1, as_of: "2026-11-24T08:01:00-06:00", status: "ok", headline: "All clear" }, false);
    expect(layout.sections.map((s) => s.key)).toEqual(["needs_decision"]);
  });
});
