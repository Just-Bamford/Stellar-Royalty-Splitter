/**
 * Local search memory for offline and slow-network use (#1610).
 *
 * - Recent searches: the last RECENT_LIMIT submitted queries, newest first.
 * - Suggestion cache: API suggestions per prefix, kept SUGGESTION_TTL_MS, at
 *   most SUGGESTION_CACHE_LIMIT prefixes (least recently stored dropped).
 *
 * Both live in localStorage, so suggestions keep working offline and appear
 * instantly while a slow API call is still in flight. Storage errors (private
 * mode, quota) degrade to "no cache" and never break search.
 */

export const RECENT_KEY = "srs_search_recent";
export const SUGGESTION_CACHE_KEY = "srs_search_suggestions";
export const RECENT_LIMIT = 10;
export const SUGGESTION_CACHE_LIMIT = 50;
export const SUGGESTION_TTL_MS = 24 * 60 * 60 * 1000;

interface CacheEntry {
  suggestions: string[];
  storedAt: number;
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Quota exceeded or storage disabled: carry on without a cache.
  }
}

const normalize = (value: string) => value.trim().toLowerCase();

export function getRecentSearches(): string[] {
  const value = read<unknown>(RECENT_KEY, []);
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** Records a submitted search at the front of the recent list (deduplicated). */
export function addRecentSearch(query: string): string[] {
  const trimmed = query.trim();
  if (!trimmed) return getRecentSearches();
  const next = [trimmed, ...getRecentSearches().filter((item) => normalize(item) !== normalize(trimmed))].slice(
    0,
    RECENT_LIMIT
  );
  write(RECENT_KEY, next);
  return next;
}

export function clearRecentSearches(): void {
  write(RECENT_KEY, []);
}

function readCache(): Record<string, CacheEntry> {
  const value = read<unknown>(SUGGESTION_CACHE_KEY, {});
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, CacheEntry>) : {};
}

export function cacheSuggestions(prefix: string, suggestions: string[], now = Date.now()): void {
  const key = normalize(prefix);
  if (!key) return;
  const cache = readCache();
  delete cache[key];
  cache[key] = { suggestions: suggestions.slice(0, 20), storedAt: now };
  const keys = Object.keys(cache);
  for (const stale of keys.slice(0, Math.max(0, keys.length - SUGGESTION_CACHE_LIMIT))) delete cache[stale];
  write(SUGGESTION_CACHE_KEY, cache);
}

/**
 * Cached suggestions for `prefix`: the exact prefix if cached, otherwise the
 * longest cached shorter prefix, filtered down to items that still match.
 */
export function getCachedSuggestions(prefix: string, now = Date.now()): string[] | null {
  const key = normalize(prefix);
  if (!key) return null;
  const cache = readCache();
  for (let length = key.length; length >= 1; length -= 1) {
    const entry = cache[key.slice(0, length)];
    if (!entry || !Array.isArray(entry.suggestions)) continue;
    if (now - entry.storedAt > SUGGESTION_TTL_MS) continue;
    return entry.suggestions.filter((item) => normalize(item).startsWith(key));
  }
  return null;
}

/**
 * Instant local suggestions: recent searches that contain the text (or all
 * recent searches for an empty box), then cached API suggestions.
 */
export function localSuggestions(prefix: string, limit = 8, now = Date.now()): string[] {
  const key = normalize(prefix);
  const recent = getRecentSearches().filter((item) => !key || normalize(item).includes(key));
  const cached = key ? getCachedSuggestions(key, now) ?? [] : [];
  return mergeSuggestions(recent, cached, limit);
}

/** Merges suggestion lists in order, dropping case-insensitive duplicates. */
export function mergeSuggestions(first: string[], second: string[], limit = 8): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of [...first, ...second]) {
    const key = normalize(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}
