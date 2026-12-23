/**
 * Health and readiness probes (#660, #1671)
 *
 * GET /health
 *   Dependency-aware health check for load balancers / Kubernetes.
 *   Verifies the critical dependencies the API needs to serve traffic —
 *   the local database, the cache (Redis when REDIS_URL is configured,
 *   otherwise the in-memory cache), and Stellar Horizon — in parallel.
 *   Returns 200 with `{ status: "healthy", dependencies: { database:
 *   "ok", cache: "ok", horizon: "ok" } }` when every critical dependency
 *   is up, and 503 with `status: "unhealthy"` and the failing dependency
 *   marked `"down"` otherwise, so a load balancer can remove the
 *   instance from rotation.
 *
 * GET /ready
 *   Readiness probe with the original boolean dependency shape
 *   (database + Horizon), kept for existing orchestrator configs.
 *
 * Both probes:
 *   - complete within 5 seconds — each dependency check is capped by
 *     HEALTH_CHECK_TIMEOUT_MS (default 4000, clamped to at most 4500)
 *     and all checks run in parallel, so a hanging dependency surfaces
 *     as "down" instead of hanging the probe;
 *   - require no authentication and are exempt from the general rate
 *     limiter (see the `skip` list in src/index.js and
 *     src/rate-limit-config.js);
 *   - expose no API keys, environment variables, URLs, or other
 *     internal configuration — only status labels.
 */

import { Router } from "express";
import { getMigrationVersion } from "../database/index.js";
import { getNetworkLabel, checkHorizonConnectivity } from "../stellar.js";
import { checkCacheHealth } from "../cache.js";
import logger from "../logger.js";

export const livenessRouter = Router();

const DEFAULT_HEALTH_TIMEOUT_MS = 4_000;
// Hard ceiling so the probe always answers inside the 5s budget (#1671),
// even if HEALTH_CHECK_TIMEOUT_MS is configured higher.
const MAX_HEALTH_TIMEOUT_MS = 4_500;

function healthTimeoutMs() {
  const parsed = parseInt(process.env.HEALTH_CHECK_TIMEOUT_MS ?? "", 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_HEALTH_TIMEOUT_MS;
  return Math.min(parsed, MAX_HEALTH_TIMEOUT_MS);
}

/**
 * Run one dependency check with a timeout. Never rejects: resolves to
 * true when the check reports healthy, false on error/timeout/down.
 */
async function runDependencyCheck(name, check, timeoutMs) {
  let timer;
  try {
    const result = await Promise.race([
      Promise.resolve().then(check),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${name} check timed out after ${timeoutMs}ms`)),
          timeoutMs
        );
      }),
    ]);
    // Checks report either a boolean or `{ connected: boolean }`.
    return typeof result === "boolean" ? result : result?.connected === true;
  } catch (err) {
    logger.warn("Health check: dependency unavailable", {
      dependency: name,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function checkDatabase() {
  // Cheap query against the migrations table — confirms the DB file is
  // open and readable without touching application tables. Throws when
  // the database is unavailable.
  getMigrationVersion();
  return true;
}

livenessRouter.get("/health", async (_req, res) => {
  const startedAt = Date.now();
  const timeoutMs = healthTimeoutMs();

  const [database, cache, horizon] = await Promise.all([
    runDependencyCheck("database", checkDatabase, timeoutMs),
    runDependencyCheck("cache", checkCacheHealth, timeoutMs),
    runDependencyCheck("horizon", checkHorizonConnectivity, timeoutMs),
  ]);

  const healthy = database && cache && horizon;
  res.status(healthy ? 200 : 503).json({
    status: healthy ? "healthy" : "unhealthy",
    ok: healthy,
    dependencies: {
      database: database ? "ok" : "down",
      cache: cache ? "ok" : "down",
      horizon: horizon ? "ok" : "down",
    },
    network: getNetworkLabel(),
    uptime: process.uptime(),
    responseTimeMs: Date.now() - startedAt,
    timestamp: new Date().toISOString(),
  });
});

livenessRouter.get("/ready", async (_req, res) => {
  const timeoutMs = healthTimeoutMs();
  const [database, horizon] = await Promise.all([
    runDependencyCheck("database", checkDatabase, timeoutMs),
    runDependencyCheck("horizon", checkHorizonConnectivity, timeoutMs),
  ]);

  const ready = database && horizon;
  res.status(ready ? 200 : 503).json({
    status: ready ? "ready" : "not_ready",
    dependencies: { database, horizon },
  });
});
