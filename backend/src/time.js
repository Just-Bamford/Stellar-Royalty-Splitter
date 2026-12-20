/**
 * UTC time helpers (#1606).
 *
 * Every timestamp the backend stores or returns is UTC:
 *
 * - SQLite's CURRENT_TIMESTAMP writes "YYYY-MM-DD HH:MM:SS" in UTC but without a
 *   zone marker. `new Date("2024-01-01 12:00:00")` parses that as *local* time,
 *   which shifts it by the server's UTC offset. `parseUtc` treats any timestamp
 *   without an explicit offset as UTC instead.
 * - API responses use ISO 8601 with a `Z` suffix (`toUtcIso`), so clients can
 *   convert to the viewer's own time zone for display.
 * - Range filters are compared in SQLite's text format (`toSqliteUtc`), because
 *   "2024-01-01T00:00:00Z" and "2024-01-01 00:00:00" do not sort together as text.
 */

const SQLITE_DATETIME = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const HAS_OFFSET = /(?:[zZ]|[+-]\d{2}:?\d{2})$/;

/**
 * Parses a timestamp as UTC. Accepts Date objects, epoch milliseconds, ISO 8601
 * strings (an explicit offset is honoured), SQLite "YYYY-MM-DD HH:MM:SS" and
 * date-only "YYYY-MM-DD" (midnight UTC). Returns null for anything unparseable.
 *
 * @param {Date|string|number|null|undefined} value
 * @returns {Date|null}
 */
export function parseUtc(value) {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? new Date(value.getTime()) : null;
  if (typeof value === "number") return Number.isFinite(value) ? new Date(value) : null;
  if (typeof value !== "string") return null;

  const trimmed = value.trim();
  let iso = trimmed;
  if (DATE_ONLY.test(trimmed)) {
    iso = `${trimmed}T00:00:00Z`;
  } else if (!HAS_OFFSET.test(trimmed)) {
    const match = SQLITE_DATETIME.exec(trimmed);
    if (!match) return null;
    iso = `${match[1]}T${match[2]}Z`;
  } else {
    iso = trimmed.replace(" ", "T");
  }

  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

/** Epoch milliseconds for a UTC timestamp, or null. */
export function parseUtcMs(value) {
  return parseUtc(value)?.getTime() ?? null;
}

/**
 * ISO 8601 UTC string with a `Z` suffix ("2024-01-01T12:00:00.000Z"), or null.
 *
 * @param {Date|string|number|null|undefined} value
 * @returns {string|null}
 */
export function toUtcIso(value) {
  return parseUtc(value)?.toISOString() ?? null;
}

/** Current time as ISO 8601 UTC. */
export function nowUtcIso() {
  return new Date().toISOString();
}

/**
 * SQLite text form in UTC ("YYYY-MM-DD HH:MM:SS"), matching what
 * CURRENT_TIMESTAMP stores, for comparing against DATETIME columns.
 * Date-only input is returned unchanged so existing day filters keep working.
 *
 * @param {Date|string|number|null|undefined} value
 * @returns {string|null}
 */
export function toSqliteUtc(value) {
  if (typeof value === "string" && DATE_ONLY.test(value.trim())) return value.trim();
  const date = parseUtc(value);
  if (!date) return null;
  return date.toISOString().slice(0, 19).replace("T", " ");
}

/** True for a timestamp string that is UTC but lacks a zone marker. */
export function isZonelessTimestamp(value) {
  return typeof value === "string" && SQLITE_DATETIME.test(value) && !HAS_OFFSET.test(value);
}

// Field names that hold timestamps in API payloads: createdAt, updated_at,
// releasedAt, blockTime, timestamp, nextRunAt, last_retry_time, ...
const TIMESTAMP_KEY = /(?:At|_at|^timestamp|Timestamp|Time|_time|Date|_date)$/;

/**
 * Returns a copy of `payload` in which zoneless SQLite timestamps stored under
 * timestamp-like keys are rewritten as ISO 8601 UTC. Other values, including
 * already-zoned strings and durations such as `cliffDuration`, are untouched.
 *
 * @template T
 * @param {T} payload
 * @param {number} [depth]
 * @returns {T}
 */
export function normalizeTimestamps(payload, depth = 0) {
  if (depth > 20 || payload === null || typeof payload !== "object") return payload;
  if (payload instanceof Date) return payload;
  if (Array.isArray(payload)) {
    let changed = false;
    const out = payload.map((item) => {
      const next = normalizeTimestamps(item, depth + 1);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? out : payload;
  }
  if (Object.getPrototypeOf(payload) !== Object.prototype && Object.getPrototypeOf(payload) !== null) {
    return payload;
  }

  let out = null;
  for (const [key, value] of Object.entries(payload)) {
    let next = value;
    if (typeof value === "string") {
      if (TIMESTAMP_KEY.test(key) && isZonelessTimestamp(value)) next = toUtcIso(value) ?? value;
    } else if (value !== null && typeof value === "object") {
      next = normalizeTimestamps(value, depth + 1);
    }
    if (next !== value) {
      out ??= { ...payload };
      out[key] = next;
    }
  }
  return out ?? payload;
}
