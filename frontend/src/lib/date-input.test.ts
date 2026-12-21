import { describe, expect, test } from "vitest";
import {
  daysInMonth,
  endOfDay,
  isLeapYear,
  isValidIsoDate,
  isWithinDateRange,
  startOfDay,
  validateDateRange,
} from "./date-input";

describe("date input helpers (#1622)", () => {
  test("leap years follow the Gregorian rules", () => {
    expect(isLeapYear(2024)).toBe(true);
    expect(isLeapYear(2023)).toBe(false);
    expect(isLeapYear(1900)).toBe(false);
    expect(isLeapYear(2000)).toBe(true);
  });

  test("every month has the right number of days, including Feb 29", () => {
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2023, 2)).toBe(28);
    expect(daysInMonth(2024, 4)).toBe(30);
    expect(daysInMonth(2024, 12)).toBe(31);
  });

  test("accepts real dates, including leap days and year boundaries", () => {
    for (const ok of ["2024-02-29", "2000-02-29", "2024-12-31", "2025-01-01"]) {
      expect(isValidIsoDate(ok)).toBe(true);
    }
  });

  test("rejects impossible dates and other formats", () => {
    for (const bad of ["2023-02-29", "2024-02-30", "2024-04-31", "2024-13-01", "2024-00-10", "2024-01-00", "24-01-01", "2024/01/01", "01/02/2024", "", "abc"]) {
      expect(isValidIsoDate(bad)).toBe(false);
    }
  });

  test("validates ranges: unset is fine, end before start is not", () => {
    expect(validateDateRange({ startDate: "", endDate: "" })).toBeNull();
    expect(validateDateRange({ startDate: "2024-02-29", endDate: "" })).toBeNull();
    expect(validateDateRange({ startDate: "2024-01-01", endDate: "2024-01-01" })).toBeNull();
    expect(validateDateRange({ startDate: "2024-12-31", endDate: "2025-01-01" })).toBeNull();
    expect(validateDateRange({ startDate: "2025-01-01", endDate: "2024-12-31" })).toMatch(/on or after the start date/);
    expect(validateDateRange({ startDate: "2023-02-29", endDate: "" })).toMatch(/Start date is not a valid date/);
    expect(validateDateRange({ startDate: "", endDate: "2024-02-30" })).toMatch(/End date is not a valid date/);
  });

  test("respects min and max bounds", () => {
    expect(validateDateRange({ startDate: "2023-12-31", endDate: "" }, { min: "2024-01-01" })).toMatch(/on or after 2024-01-01/);
    expect(validateDateRange({ startDate: "", endDate: "2030-01-01" }, { max: "2025-12-31" })).toMatch(/on or before 2025-12-31/);
  });

  test("range filtering is inclusive of whole days in local time", () => {
    const range = { startDate: "2024-02-29", endDate: "2024-02-29" };
    expect(isWithinDateRange(new Date(2024, 1, 29, 0, 0, 0).getTime(), range)).toBe(true);
    expect(isWithinDateRange(new Date(2024, 1, 29, 23, 59, 59, 999).getTime(), range)).toBe(true);
    expect(isWithinDateRange(new Date(2024, 1, 28, 23, 59, 59).getTime(), range)).toBe(false);
    expect(isWithinDateRange(new Date(2024, 2, 1, 0, 0, 0).getTime(), range)).toBe(false);
    expect(endOfDay("2024-12-31") - startOfDay("2024-12-31")).toBe(24 * 60 * 60 * 1000 - 1);
    expect(isWithinDateRange(Date.now(), {})).toBe(true);
  });
});
