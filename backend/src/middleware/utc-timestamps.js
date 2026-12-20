import { normalizeTimestamps } from "../time.js";

/**
 * Rewrites zoneless SQLite timestamps in JSON responses as ISO 8601 UTC
 * ("2024-01-01 12:00:00" -> "2024-01-01T12:00:00.000Z") so every client gets an
 * unambiguous instant to convert to the viewer's time zone (#1606).
 */
export function utcTimestampsMiddleware() {
  return function utcTimestamps(_req, res, next) {
    const json = res.json.bind(res);
    res.json = (body) => json(normalizeTimestamps(body));
    next();
  };
}
