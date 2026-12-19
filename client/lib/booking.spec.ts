import { describe, expect, it } from "vitest";
import {
  buildChargersQuery,
  canCancelBooking,
  estimateBookingTotal,
  formatHoldRemaining,
  isSafeImageUrl,
} from "./booking";

describe("estimateBookingTotal", () => {
  it("computes hourly booking estimates and rejects sub-30m windows", () => {
    expect(estimateBookingTotal("2026-12-20T10:00", "2026-12-20T11:30", 120)).toEqual({
      hours: 1.5,
      totalInr: 180,
    });
    expect(estimateBookingTotal("2026-12-20T10:00", "2026-12-20T10:15", 120)).toBeNull();
  });

  it("accepts exact 30m minimum and 24h maximum windows and rounds to 2 decimals", () => {
    expect(estimateBookingTotal("2026-12-20T10:00", "2026-12-20T10:30", 99)).toEqual({
      hours: 0.5,
      totalInr: 49.5,
    });
    expect(estimateBookingTotal("2026-12-20T10:00", "2026-12-21T10:00", 100)).toEqual({
      hours: 24,
      totalInr: 2400,
    });
    expect(estimateBookingTotal("2026-12-20T10:00", "2026-12-20T10:40", 100)).toEqual({
      hours: 0.67,
      totalInr: 66.67,
    });
  });

  it("rejects over-24h, reversed, invalid dates, and non-positive rates", () => {
    expect(estimateBookingTotal("2026-12-20T10:00", "2026-12-21T10:01", 100)).toBeNull();
    expect(estimateBookingTotal("2026-12-20T12:00", "2026-12-20T11:00", 100)).toBeNull();
    expect(estimateBookingTotal("invalid", "2026-12-20T11:00", 100)).toBeNull();
    expect(estimateBookingTotal("2026-12-20T10:00", "2026-12-20T11:00", 0)).toBeNull();
    expect(estimateBookingTotal("2026-12-20T10:00", "2026-12-20T11:00", -50)).toBeNull();
  });
});

describe("canCancelBooking", () => {
  const start = "2026-12-20T12:00:00Z";

  it("allows cancelling paid bookings strictly more than 1 hour before start", () => {
    const startMs = Date.parse(start);
    expect(canCancelBooking({ status: "paid", start }, startMs - 3600_001)).toBe(true);
    expect(canCancelBooking({ status: "paid", start }, startMs - 3600_000)).toBe(false);
    expect(canCancelBooking({ status: "paid", start }, startMs - 1800_000)).toBe(false);
  });

  it("rejects non-paid bookings regardless of start time", () => {
    const earlyMs = Date.parse(start) - 86_400_000;
    expect(canCancelBooking({ status: "created", start }, earlyMs)).toBe(false);
    expect(canCancelBooking({ status: "cancelled", start }, earlyMs)).toBe(false);
    expect(canCancelBooking({ status: "completed", start }, earlyMs)).toBe(false);
  });
});

describe("formatHoldRemaining", () => {
  it("formats active countdowns and handles expired or missing timestamps", () => {
    const now = Date.parse("2026-12-20T10:00:00Z");
    expect(formatHoldRemaining("2026-12-20T10:09:05Z", now)).toBe("9:05 left");
    expect(formatHoldRemaining("2026-12-20T10:00:00Z", now)).toBe("Expired");
    expect(formatHoldRemaining("2026-12-20T09:55:00Z", now)).toBe("Expired");
    expect(formatHoldRemaining(null, now)).toBeNull();
  });
});

describe("buildChargersQuery", () => {
  it("omits empty and all filters and includes valid location coordinates", () => {
    expect(buildChargersQuery({ pricing: "all", plug: "all" })).toBe("");
    expect(
      buildChargersQuery({
        lat: 12.9716,
        lng: 77.5946,
        distanceKm: 25,
        pricing: "private",
        plug: "ccs",
      }),
    ).toBe("?lat=12.9716&lng=77.5946&distance_km=25&plug=ccs&pricing=private");
    expect(buildChargersQuery({ lat: 12.97, lng: null, pricing: "free" })).toBe("?pricing=free");
  });
});

describe("isSafeImageUrl", () => {
  it("allows http(s) and single-slash relative URLs and blocks unsafe schemes", () => {
    expect(isSafeImageUrl("https://example.com/charger.jpg")).toBe(true);
    expect(isSafeImageUrl("http://localhost:8000/media/c1.png")).toBe(true);
    expect(isSafeImageUrl("/static/charger.png")).toBe(true);
    expect(isSafeImageUrl("//evil.com/x.png")).toBe(false);
    expect(isSafeImageUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeImageUrl("data:image/svg+xml;base64,abc")).toBe(false);
    expect(isSafeImageUrl("")).toBe(false);
  });
});
