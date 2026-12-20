/**
 * UTC timestamp parsing for display (#1606).
 *
 * The API returns ISO 8601 UTC ("2024-01-01T12:00:00.000Z"). Older payloads,
 * caches and some endpoints still carry SQLite's zoneless UTC text
 * ("2024-01-01 12:00:00"). `new Date()` would read that as the *viewer's*
 * local time and shift it by their UTC offset, so every timestamp shown to
 * the user goes through `parseUtcTimestamp`, which treats a missing offset as
 * UTC. Formatting then converts to the viewer's own time zone.
 */

const ZONELESS_DATETIME = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Parses a UTC timestamp; returns null when it cannot be parsed. */
export function parseUtcTimestamp(value: Date | number | string | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
  if (typeof value === "number") return Number.isFinite(value) ? new Date(value) : null;
  const trimmed = value.trim();
  let iso = trimmed;
  if (DATE_ONLY.test(trimmed)) iso = `${trimmed}T00:00:00Z`;
  else {
    const match = ZONELESS_DATETIME.exec(trimmed);
    if (match) iso = `${match[1]}T${match[2]}Z`;
  }
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

/** Epoch milliseconds for a UTC timestamp, or NaN (sorts/filters like Date). */
export function utcMs(value: Date | number | string | null | undefined): number {
  return parseUtcTimestamp(value)?.getTime() ?? Number.NaN;
}

/** Start of a calendar day picked in the viewer's time zone ("YYYY-MM-DD"). */
export function localDayStart(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1, 0, 0, 0, 0).getTime();
}

/** End (last millisecond) of a calendar day in the viewer's time zone. */
export function localDayEnd(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1, 23, 59, 59, 999).getTime();
}
