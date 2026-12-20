/**
 * UTC timestamp display (#1606): zoneless server timestamps are UTC and are
 * rendered in the viewer's own time zone.
 */
import { describe, it, expect } from "vitest";
import { localDayEnd, localDayStart, parseUtcTimestamp, utcMs } from "./time";
import { formatDateTime } from "./localization";

describe("parseUtcTimestamp", () => {
  it("reads SQLite zoneless text as UTC", () => {
    expect(parseUtcTimestamp("2024-01-01 12:00:00")?.toISOString()).toBe("2024-01-01T12:00:00.000Z");
    expect(parseUtcTimestamp("2024-01-01T12:00:00")?.toISOString()).toBe("2024-01-01T12:00:00.000Z");
  });

  it("honours explicit offsets and Z", () => {
    expect(parseUtcTimestamp("2024-01-01T12:00:00Z")?.toISOString()).toBe("2024-01-01T12:00:00.000Z");
    expect(parseUtcTimestamp("2024-01-01T12:00:00+05:30")?.toISOString()).toBe("2024-01-01T06:30:00.000Z");
  });

  it("returns null / NaN for unparseable input", () => {
    expect(parseUtcTimestamp("nope")).toBeNull();
    expect(Number.isNaN(utcMs(null))).toBe(true);
  });
});

describe("formatDateTime", () => {
  it("renders the UTC instant in the requested time zone", () => {
    const options = { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", hour12: false } as const;
    // 12:00 UTC is 07:00 in New York in January, whichever form the server sent.
    expect(formatDateTime("2024-01-01 12:00:00", "en", options)).toBe("07:00");
    expect(formatDateTime("2024-01-01T12:00:00.000Z", "en", options)).toBe("07:00");
    expect(formatDateTime("2024-01-01 12:00:00", "en", { ...options, timeZone: "Asia/Kolkata" })).toBe("17:30");
  });
});

describe("local day bounds", () => {
  it("covers the whole calendar day in the viewer's zone", () => {
    const start = localDayStart("2024-03-10");
    const end = localDayEnd("2024-03-10");
    expect(new Date(start).getHours()).toBe(0);
    expect(new Date(end).getHours()).toBe(23);
    expect(end - start).toBeGreaterThanOrEqual(23 * 3600_000 - 1);
  });
});
