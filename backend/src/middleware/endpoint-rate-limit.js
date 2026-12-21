/**
 * Per-endpoint-type rate limiting.
 *
 * Limits are resolved from src/rate-limit-config.js so they can be tuned with
 * environment variables, and every limiter returns the standard 429 payload
 * with Retry-After plus X-RateLimit-* headers.
 */

import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import logger from "../logger.js";
import { sendError } from "../error-response.js";
import { getRateLimitConfig } from "../rate-limit-config.js";

const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const LIMIT_MESSAGES = {
  login: "Too many authentication attempts, please try again later.",
  mutation: "Too many mutation requests, please slow down.",
  export: "Too many export requests, please slow down.",
  admin: "Too many admin requests, please slow down.",
};

function ipKey(req) {
  return `ip:${ipKeyGenerator(req.ip)}`;
}

function userKey(req) {
  const user =
    req.headers["x-api-key"] ||
    req.headers["x-user-id"] ||
    req.user?.walletAddress ||
    req.user?.id;

  return user ? `user:${user}` : ipKey(req);
}

/**
 * Build an express-rate-limit middleware for one configured tier.
 *
 * Login/admin limits are per IP; mutation and export limits are per
 * authenticated user (falling back to IP for anonymous callers).
 */
export function createEndpointLimiter(tier, overrides = {}) {
  const config = getRateLimitConfig();
  const settings = { ...config[tier], ...overrides };
  const windowMs = settings.windowMs ?? 60_000;
  const max = settings.max ?? settings.anonymousMax ?? 100;

  return rateLimit({
    windowMs,
    limit: max,
    standardHeaders: true,
    legacyHeaders: true,
    keyGenerator: tier === "login" || tier === "admin" ? ipKey : userKey,
    skip: tier === "mutation" ? (req) => !MUTATION_METHODS.has(req.method) : undefined,
    handler: (req, res) => {
      logger.warn(`${tier} rate limit exceeded`, {
        ip: req.ip,
        path: req.originalUrl,
        method: req.method,
        tier,
      });
      res.set("Retry-After", String(Math.ceil(windowMs / 1000)));
      sendError(res, 429, "too_many_requests", LIMIT_MESSAGES[tier] ?? LIMIT_MESSAGES.mutation);
    },
  });
}

export const loginLimiter = createEndpointLimiter("login");
export const mutationLimiter = createEndpointLimiter("mutation");
export const exportLimiter = createEndpointLimiter("export");

/**
 * Ensure X-RateLimit-Limit and X-RateLimit-Remaining are present on every
 * response, including routes without a dedicated limiter. Individual
 * limiters overwrite these values with their real counters.
 */
export function rateLimitHeaders(req, res, next) {
  const config = getRateLimitConfig();
  const max = req.headers["x-api-key"]
    ? config.general.authenticatedMax
    : config.general.anonymousMax;

  if (!res.hasHeader("X-RateLimit-Limit")) res.setHeader("X-RateLimit-Limit", String(max));
  if (!res.hasHeader("X-RateLimit-Remaining")) res.setHeader("X-RateLimit-Remaining", String(max));
  next();
}
