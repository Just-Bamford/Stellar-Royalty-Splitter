/**
 * Rate-limit tiers, resolved from the environment (#1604).
 *
 * Single source of truth for the limiter configuration in src/index.js AND
 * the "Rate limits" section of the OpenAPI spec, so documentation cannot drift
 * from enforcement.
 */

function int(value, fallback) {
  const n = parseInt(value ?? "", 10);
  return Number.isNaN(n) ? fallback : n;
}

/**
 * @param {Record<string, string | undefined>} env
 */
export function getRateLimitConfig(env = process.env) {
  const windowMs = int(env.RATE_LIMIT_WINDOW_MS, 60_000);
  return {
    general: {
      windowMs,
      anonymousMax: int(env.RATE_LIMIT_MAX, 100),
      authenticatedMax: int(env.RATE_LIMIT_AUTH_MAX, 1000),
      key: "x-api-key when present, otherwise client IP",
      env: ["RATE_LIMIT_WINDOW_MS", "RATE_LIMIT_MAX", "RATE_LIMIT_AUTH_MAX"],
      exempt: ["/api/v1/health", "/api/health", "/health", "/ready"],
    },
    write: {
      windowMs: int(env.RATE_LIMIT_WRITE_WINDOW_MS, 60_000),
      max: int(env.RATE_LIMIT_WRITE_MAX, 10),
      key: "client IP",
      env: ["RATE_LIMIT_WRITE_WINDOW_MS", "RATE_LIMIT_WRITE_MAX"],
    },
    read: {
      windowMs,
      max: int(env.RATE_LIMIT_READ_MAX, 30),
      key: "x-api-key when present, otherwise client IP",
      env: ["RATE_LIMIT_WINDOW_MS", "RATE_LIMIT_READ_MAX"],
    },
    simulate: {
      windowMs: int(env.RATE_LIMIT_SIMULATE_WINDOW_MS ?? env.RATE_LIMIT_WINDOW_MS, 60_000),
      max: int(env.RATE_LIMIT_SIMULATE_MAX, 20),
      key: "x-api-key when present, otherwise client IP",
      env: ["RATE_LIMIT_SIMULATE_WINDOW_MS", "RATE_LIMIT_SIMULATE_MAX"],
    },
    login: {
      windowMs: int(env.RATE_LIMIT_LOGIN_WINDOW_MS ?? env.RATE_LIMIT_WINDOW_MS, 60_000),
      max: int(env.RATE_LIMIT_LOGIN_MAX, 5),
      key: "client IP",
      env: ["RATE_LIMIT_LOGIN_WINDOW_MS", "RATE_LIMIT_LOGIN_MAX"],
    },
    mutation: {
      windowMs,
      max: int(env.RATE_LIMIT_MUTATION_MAX, 100),
      key: "x-api-key, x-user-id or authenticated user; otherwise client IP",
      env: ["RATE_LIMIT_WINDOW_MS", "RATE_LIMIT_MUTATION_MAX"],
    },
    export: {
      windowMs,
      max: int(env.RATE_LIMIT_EXPORT_MAX, 2),
      key: "x-api-key, x-user-id or authenticated user; otherwise client IP",
      env: ["RATE_LIMIT_WINDOW_MS", "RATE_LIMIT_EXPORT_MAX"],
    },
    admin: {
      windowMs: int(env.RATE_LIMIT_ADMIN_WINDOW_MS, 60_000),
      max: int(env.RATE_LIMIT_ADMIN_MAX, 5),
      key: "client IP",
      env: ["RATE_LIMIT_ADMIN_WINDOW_MS", "RATE_LIMIT_ADMIN_MAX"],
    },
  };
}

/** Limiter identifiers used in src/index.js, mapped to their tier name. */
export const LIMITER_TIERS = {
  writeLimiter: "write",
  readLimiter: "read",
  simulateLimiter: "simulate",
  adminLimiter: "admin",
};
