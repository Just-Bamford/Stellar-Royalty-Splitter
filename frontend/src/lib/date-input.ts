/**
 * Date input helpers (#1622).
 *
 * Dates travel as `YYYY-MM-DD` strings — the value format of a native
 * `<input type="date">`. Browsers without a native picker fall back to a text
 * field, so typed values are validated here instead of trusting the input.
 */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Days in `month` (1-12) of `year`, e.g. 29 for February 2024. */
export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** True for a real calendar date written as YYYY-MM-DD (rejects 2023-02-29, 2024-02-30, 2024-13-01). */
export function isValidIsoDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

/** Local midnight at the start of the date, in ms. */
export function startOfDay(value: string): number {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
}

/** Last millisecond of the date in local time, in ms. */
export function endOfDay(value: string): number {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
}

export interface DateRangeValue {
  startDate: string;
  endDate: string;
}

/**
 * Validates an optional date range. Empty values mean "unset" and are valid.
 * Returns a user-facing error message, or null when the range is usable.
 */
export function validateDateRange(range: DateRangeValue, bounds: { min?: string; max?: string } = {}): string | null {
  const { startDate, endDate } = range;
  if (startDate && !isValidIsoDate(startDate)) return "Start date is not a valid date. Use YYYY-MM-DD.";
  if (endDate && !isValidIsoDate(endDate)) return "End date is not a valid date. Use YYYY-MM-DD.";
  if (startDate && endDate && endDate < startDate) return "End date must be on or after the start date.";
  for (const [label, value] of [["Start", startDate], ["End", endDate]] as const) {
    if (!value) continue;
    if (bounds.min && value < bounds.min) return `${label} date must be on or after ${bounds.min}.`;
    if (bounds.max && value > bounds.max) return `${label} date must be on or before ${bounds.max}.`;
  }
  return null;
}

/** Keeps items whose timestamp falls inside the (inclusive, local-time) date range. */
export function isWithinDateRange(timestampMs: number, range: Partial<DateRangeValue>): boolean {
  if (range.startDate && timestampMs < startOfDay(range.startDate)) return false;
  if (range.endDate && timestampMs > endOfDay(range.endDate)) return false;
  return true;
}
