/**
 * Time zone handling (#1606): timestamps are stored and compared in UTC and
 * returned as ISO 8601 with a `Z`, whatever the server's own time zone is.
 * Each scenario runs with the process in PST, EST, UTC and IST.
 */
import { describe, test, expect, beforeEach, afterAll } from "@jest/globals";
import express from "express";
import request from "supertest";
import {
  parseUtc,
  parseUtcMs,
  toUtcIso,
  toSqliteUtc,
  normalizeTimestamps,
  isZonelessTimestamp,
} from "../src/time.js";
import { utcTimestampsMiddleware } from "../src/middleware/utc-timestamps.js";
import { computeNextRun, nextInterval } from "../src/schedule-calculator.js";

const { computeVesting } = await import("../src/database/vesting.js");

const ZONES = ["America/Los_Angeles", "America/New_York", "UTC", "Asia/Kolkata"];
const originalTz = process.env.TZ;

function inEachZone(name, fn) {
  describe.each(ZONES)(`${name} (TZ=%s)`, (zone) => {
    beforeEach(() => {
      process.env.TZ = zone;
    });
    fn();
  });
}

afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

inEachZone("parsing", () => {
  test("SQLite CURRENT_TIMESTAMP text is read as UTC, not local time", () => {
    expect(parseUtcMs("2024-01-01 12:00:00")).toBe(Date.UTC(2024, 0, 1, 12, 0, 0));
    expect(toUtcIso("2024-01-01 12:00:00")).toBe("2024-01-01T12:00:00.000Z");
  });

  test("zoneless ISO strings are UTC; explicit offsets are honoured", () => {
    expect(toUtcIso("2024-07-01T09:15:30")).toBe("2024-07-01T09:15:30.000Z");
    expect(toUtcIso("2024-07-01T09:15:30+05:30")).toBe("2024-07-01T03:45:30.000Z");
    expect(toUtcIso("2024-07-01T09:15:30-08:00")).toBe("2024-07-01T17:15:30.000Z");
    expect(toUtcIso("2024-07-01T09:15:30Z")).toBe("2024-07-01T09:15:30.000Z");
  });

  test("date-only values are midnight UTC", () => {
    expect(toUtcIso("2024-03-10")).toBe("2024-03-10T00:00:00.000Z");
  });

  test("invalid input yields null rather than a shifted date", () => {
    expect(parseUtc("not a date")).toBeNull();
    expect(parseUtc("")).toBeNull();
    expect(parseUtc(null)).toBeNull();
    expect(toUtcIso("2024-13-45 99:00:00")).toBeNull();
  });
});

inEachZone("filters", () => {
  test("ISO range bounds become SQLite UTC text so they compare with stored rows", () => {
    expect(toSqliteUtc("2024-01-01T17:30:00-05:00")).toBe("2024-01-01 22:30:00");
    expect(toSqliteUtc("2024-01-01T00:00:00Z")).toBe("2024-01-01 00:00:00");
    // Day filters keep their existing behaviour.
    expect(toSqliteUtc("2024-01-01")).toBe("2024-01-01");
    // Text comparison now orders correctly against CURRENT_TIMESTAMP values.
    expect("2024-01-01 22:00:00" < toSqliteUtc("2024-01-01T17:30:00-05:00")).toBe(true);
  });
});

inEachZone("vesting", () => {
  const schedule = {
    startTime: "2024-01-01 00:00:00", // as SQLite would hand it back
    cliffDuration: 86_400, // 1 day
    vestingDuration: 864_000, // 10 days
    totalAmount: "1000",
    releasedAmount: "0",
  };

  test("the cliff ends exactly one day after the UTC start", () => {
    expect(computeVesting(schedule, "2024-01-01T23:59:59Z").status).toBe("cliff");
    expect(computeVesting(schedule, "2024-01-02T00:00:00Z")).toEqual({
      vestedAmount: "100",
      releasableAmount: "100",
      status: "vesting",
    });
  });

  test("full vesting lands on the UTC instant, independent of server zone", () => {
    expect(computeVesting(schedule, "2024-01-10T23:59:59Z").status).toBe("vesting");
    expect(computeVesting(schedule, "2024-01-11T00:00:00Z").status).toBe("fully_vested");
  });

  test("a current time given with an offset is converted, not misread", () => {
    // 2024-01-02T05:30+05:30 is exactly 2024-01-02T00:00Z.
    expect(computeVesting(schedule, "2024-01-02T05:30:00+05:30").vestedAmount).toBe("100");
  });

  test("an unparseable start time is an error, not NaN maths", () => {
    expect(() => computeVesting({ ...schedule, startTime: "soon" }, "2024-01-02T00:00:00Z")).toThrow(
      /Invalid vesting time/
    );
  });
});

inEachZone("payment schedules", () => {
  test("a zoneless SQLite anchorDate is anchored to UTC midnight", () => {
    const now = new Date("2024-01-10T12:00:00Z");
    const next = computeNextRun(
      { type: "custom", intervalDays: 7, hourOfDay: 9, anchorDate: "2024-01-01 00:00:00" },
      now
    );
    expect(next).toBe("2024-01-15T09:00:00.000Z");
    expect(nextInterval(now, "2024-01-01 00:00:00", 7, 9)).toBe(next);
  });
});

describe("API responses", () => {
  test("normalizeTimestamps rewrites zoneless timestamps under timestamp keys only", () => {
    const body = {
      timestamp: "2024-01-01 12:00:00",
      createdAt: "2024-01-01 12:00:00",
      updated_at: "2024-01-01 12:00:00",
      releasedAt: "2024-01-01T12:00:00.000Z",
      blockTime: "2024-01-01 12:00:00",
      cliffDuration: 86400,
      memo: "2024-01-01 12:00:00",
      nested: [{ nextRunAt: "2024-02-01 09:00:00" }],
    };
    expect(normalizeTimestamps(body)).toEqual({
      timestamp: "2024-01-01T12:00:00.000Z",
      createdAt: "2024-01-01T12:00:00.000Z",
      updated_at: "2024-01-01T12:00:00.000Z",
      releasedAt: "2024-01-01T12:00:00.000Z",
      blockTime: "2024-01-01T12:00:00.000Z",
      cliffDuration: 86400,
      memo: "2024-01-01 12:00:00",
      nested: [{ nextRunAt: "2024-02-01T09:00:00.000Z" }],
    });
  });

  test("payloads with nothing to change are returned as-is", () => {
    const body = { createdAt: "2024-01-01T00:00:00Z", items: [1, 2] };
    expect(normalizeTimestamps(body)).toBe(body);
    expect(isZonelessTimestamp("2024-01-01T00:00:00Z")).toBe(false);
  });

  test("the middleware returns ISO 8601 UTC with timezone info", async () => {
    const app = express();
    app.use(utcTimestampsMiddleware());
    app.get("/tx", (_req, res) =>
      res.json({ transactions: [{ id: 1, timestamp: "2024-01-01 12:00:00", createdAt: "2024-01-01 12:00:00" }] })
    );
    const response = await request(app).get("/tx");
    expect(response.body.transactions[0]).toEqual({
      id: 1,
      timestamp: "2024-01-01T12:00:00.000Z",
      createdAt: "2024-01-01T12:00:00.000Z",
    });
  });
});
