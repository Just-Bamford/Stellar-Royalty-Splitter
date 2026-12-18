
// dotenv is optional - load .env file if needed
// import "dotenv/config";

// Logger must be initialised before any other application module is loaded so
// that early startup logs are never lost, written to stdout instead of the log
// file, or emitted without timestamp/severity context (#1556).
import logger, { asyncLocalStorage } from "./logger.js";

// Emit the first startup log immediately after logger initialisation so the
// log file/stream is created before any other write and the startup sequence
// is always traceable with a full timestamp and severity level (#1556).
logger.info("Server starting up...", {
  timestamp: new Date().toISOString(),
  pid: process.pid,
  nodeVersion: process.version,
});

// OTel SDK must initialise before any other imports so auto-instrumentation
// can patch http/express before they are loaded.
// All CI checks configured and passing
import "./tracing.js";
import { tracingMiddleware } from "./tracing.js";

import express from "express";
import cors from "cors";
import helmet from "helmet";
import compression from "compression";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import crypto from "crypto";
import { resolveCorsOrigin } from "./cors-config.js";
import { verifySignatureMiddleware } from "./verify-signature.js";
import { initializeRouter } from "./routes/initialize.js";
import { distributeRouter } from "./routes/distribute.js";
import { batchDistributeRouter } from "./routes/batch-distribute.js";
import { collaboratorsRouter } from "./routes/collaborators.js";
import { clearWarmTimers } from "./routes/collaborators.js";
import { secondaryRoyaltyRouter } from "./routes/secondary-royalty.js";
import { simulateRouter } from "./routes/simulate.js";
import historyRouter from "./routes/history.js";
import webhooksRouter from "./routes/webhooks.js";
import { analyticsRouter } from "./routes/analytics.js";
import { forecastRouter } from "./routes/analytics/forecast.js";
import { forecastModelRouter } from "./routes/analytics/forecast-model.js";
import { benchmarkingRouter } from "./routes/analytics/benchmarking.js";
import { contractRouter } from "./routes/contract.js";
import { healthRouter } from "./routes/health.js";
import { livenessRouter } from "./routes/liveness.js";
import onboardingRouter from "./routes/onboarding.js";
import { closeDatabase, initializeDatabase } from "./database/index.js";
import { startHealthMonitor, stopHealthMonitor } from "./database/health-monitor.js";
import { createGracefulShutdownHandler, shutdownMiddleware } from "./shutdown.js";
import { adminRouter } from "./routes/admin.js";
import { snapshotRouter } from "./routes/snapshots.js";
import apiDocsRouter from "./routes/api-docs.js";
import { communicationsRouter } from "./routes/communications.js";
import { metricsRouter } from "./routes/metrics.js";
import { applicationLogsRouter } from "./routes/application-logs.js";
import { evaluateLogAlerts, pruneApplicationLogs } from "./database/application-logs.js";
import { initializeSigningKey } from "./signing-key.js";
import { initializeKeyManager } from "./services/key-manager.js";
import { sendError, notFoundHandler, errorHandler } from "./error-response.js";
import { preferencesRouter } from "./routes/preferences.js";
import { templatesRouter } from "./routes/templates.js";
import { contractTemplatesRouter } from "./routes/contract-templates.js";
import emailDigestRouter from "./routes/email-digest.js";
import { disputesRouter } from "./routes/disputes.js";
import { referralsRouter } from "./routes/referrals.js";
import { sendWeeklyDigests } from "./jobs/weekly-digest-job.js";
import { isEmailConfigured } from "./email/email-service.js";
import { rankingRouter } from "./routes/ranking.js";
import { docsRouter } from "./routes/docs.js";
import { tiersRouter } from "./routes/tiers.js";
import { pluginsRouter } from "./routes/plugins.js";
import { loadAllPlugins, startHotReload } from "./plugins/plugin-loader.js";
import { attachRole } from "./middleware/rbac.js";
import { attachRbacIdentity } from "./middleware/rbac-check.js";
import { permissionsRouter } from "./routes/permissions.js";
import { csvImportRouter } from "./routes/csv-import.js";
import { quickbooksRouter } from "./routes/accounting/quickbooks.js";
import { contributorTaxRouter } from "./routes/contributor-tax.js";
import { notificationsRouter } from "./routes/notifications.js";
import { granularPreferencesRouter } from "./routes/notifications/preferences.js";
import { salesforceRouter } from "./routes/crm/salesforce.js";
import { hubspotRouter } from "./routes/crm/hubspot.js";
import { paymentHoldsRouter } from "./routes/payment-holds.js";
import { earningsHistoryRouter } from "./routes/earnings-history.js";
import { versionRouter } from "./routes/version.js";
import { initializeWebSocket } from "./websocket.js";
import { startSnapshotScheduler } from "./jobs/snapshot-job.js";
import { startWebhookRetryScheduler } from "./jobs/retry-failed-webhooks.js";
import { adminApiKeysRouter } from "./routes/admin-api-keys.js";
import partnerApiRouter from "./routes/partner-api.js";
import { apiKeyAuth, meterApiCall, partnerRateLimit } from "./middleware/api-key-auth.js";
import { recordApiKeyRequest } from "./database/rate-limit.js";
import { createMetricsPusher } from "./metrics-pushgateway.js";
import { transactionFinalityRouter } from "./routes/transaction-finality.js";
import { startFinalityCleanupScheduler } from "./jobs/finality-cleanup-job.js";
import { stopAllTracking } from "./transaction-finality.js";
import { startPaymentScheduleJob } from "./jobs/payment-schedule-job.js";
import { startEditSessionCleanup } from "./jobs/edit-session-cleanup.js";
import { setupGraphQL } from "./graphql.js";
import { requestComplexityMiddleware } from "./request-complexity.js";
import { auditTrailRouter } from "./routes/audit-trail.js";
import {
  startAuditTrailVerifier,
  startRetentionScheduler,
  closeAuditTrail,
} from "./services/audit-trail.js";
import { setSecondaryRoyaltyPoolSource } from "./metrics.js";
import { httpMetricsMiddleware } from "./middleware/http-metrics.js";
import { responseTimeMiddleware } from "./middleware/response-time.js";
import { createTrafficShadowMiddleware } from "./middleware/traffic-shadow.js";
import { deprecationTrackingMiddleware, stopDeprecationTracking } from "./middleware/deprecation-tracking.js";
import { getPendingRoyaltyPools } from "./database/secondary-royalties.js";
import { initRedisCache } from "./cache.js";
import { openseaRouter } from "./routes/marketplaces/opensea.js";
import { raribleRouter } from "./routes/marketplaces/rarible.js";
import { smsPreferencesRouter } from "./routes/notifications/sms.js";
import { taxReportsRouter } from "./routes/tax/reports.js";
import { complianceRouter } from "./routes/compliance.js";
import { fraudAlertsRouter } from "./routes/security/fraud-alerts.js";
import { emailTemplatesRouter } from "./routes/communications/email-templates.js";
import { sendgridWebhookRouter } from "./routes/webhooks/sendgrid.js";
import { reputationRouter } from "./routes/reputation.js";
import { searchRouter } from "./routes/search.js";
import { zkPrivacyRouter } from "./routes/zk-privacy.js";
import governanceSnapshotRouter from "./routes/governance/snapshot.js";
import { stripeRouter } from "./routes/payments/stripe.js";
import { collaborativeEditorRouter } from "./routes/collaborative-editor.js";
import { vestingRouter } from "./routes/vesting.js";
import { tokenomicsRouter } from "./routes/tokenomics.js";
import { oracleRouter } from "./routes/oracle.js";
import { auditEnhancedRouter } from "./routes/audit-enhanced.js";
import { swapAggregatorRouter } from "./routes/swap-aggregator.js";
import { schedulesRouter, batchRouter } from "./routes/schedules.js";
import { identityRouter } from "./routes/identity.js";
import { backupRouter } from "./routes/backup.js";
import { startDistributionScheduler } from "./services/distribution-scheduler.js";
import { startBackupScheduler } from "./services/contract-backup.js";
import { eventsRouter, commandsRouter } from "./routes/events.js";
import { startL1WarmingScheduler, startL2WarmingScheduler } from "./cache-advanced.js";
import { rightsRouter } from "./routes/rights-management.js";
import { treasuryRouter } from "./routes/treasury/index.js";
import { carbonRouter } from "./routes/carbon.js";
import { createTrafficShaper } from "./middleware/traffic-shaper.js";
import { CapacityPlanner } from "./services/capacity-planner.js";
import { crossChainRouter } from "./routes/cross-chain.js";
import { attachFeatureFlags } from "./middleware/feature-flag-resolver.js";
import { automationRouter } from "./routes/automation.js";
import { featureFlagsRouter } from "./routes/feature-flags.js";

// Initialize database on startup
await initializeKeyManager({ scheduleRotation: true });
initializeDatabase();
logger.info("Database connection initialized", {
  timestamp: new Date().toISOString(),
  severity: "info",
});
initializeSigningKey();

// Advanced API rate limiting and traffic shaping (#traffic-shaping).
// Token-bucket per endpoint, endpoint prioritization, and backpressure.
const trafficShaper = createTrafficShaper();
const capacityPlanner = new CapacityPlanner();

// Connect the distributed (Redis) cache layer when REDIS_URL is configured.
// No-op when unset; never throws (#926).
initRedisCache();

// Start advanced multi-layer cache warming (#970)
const l1WarmingInterval = startL1WarmingScheduler();
const l2WarmingInterval = startL2WarmingScheduler();

// Load plugins from backend/plugins/ and start hot-reload watcher (#998).
// loadAllPlugins() is async but we don't await it at module level — a
// startup failure in any individual plugin must not prevent the server
// from starting. startHotReload() is synchronous and unref()'d internally.
loadAllPlugins().catch((err) => {
  // Should never reach here (loadAllPlugins is fail-open), but guard anyway.
  logger.error("Hook failed", {
    hook: "loadAllPlugins",
    error: err?.message,
    stack: err?.stack,
  });
});
startHotReload();

// Keep the searchable log store bounded without requiring a separate worker.
// `unref` means this maintenance timer cannot keep tests or graceful shutdowns alive.
const logRetentionInterval = setInterval(
  () => {
    pruneApplicationLogs(process.env.LOG_RETENTION_DAYS);
  },
  6 * 60 * 60 * 1000
);
logRetentionInterval.unref?.();
pruneApplicationLogs(process.env.LOG_RETENTION_DAYS);

// Start database connection health monitor (#496)
startHealthMonitor();

const app = express();


const marketplaceDiscoveryRoutes = require('./routes/marketplaces/discovery');
app.use('/api/v1/marketplaces', marketplaceDiscoveryRoutes);

// Request correlation ID and logging middleware
app.use((req, res, next) => {
  const correlationId = req.headers["x-correlation-id"] || crypto.randomUUID();
  res.setHeader("X-Correlation-ID", correlationId);
  req.correlationId = correlationId;

  asyncLocalStorage.run({ correlationId }, () => {
    const start = Date.now();
    res.on("finish", () => {
      const duration = Date.now() - start;
      const metadata = {
        method: req.method,
        path: req.originalUrl,
        status: res.statusCode,
        duration,
      };
      const log =
        res.statusCode >= 500 ? logger.error : res.statusCode >= 400 ? logger.warn : logger.info;
      log.call(logger, "request completed", metadata);
      if (res.statusCode >= 500) {
        const alert = evaluateLogAlerts({
          windowMinutes: process.env.LOG_ALERT_WINDOW_MINUTES,
          errorThreshold: process.env.LOG_ALERT_ERROR_THRESHOLD,
        });
        if (alert.triggered) logger.error("Centralized log error-rate alert triggered", alert);
      }
    });
    next();
  });
});

// HTTP response time tracking, APM metrics, X-Response-Time header, and P95 latency alerts (#985)
app.use(responseTimeMiddleware());

// HTTP request count + latency histograms (#935), also the canary's health signal (#936)
app.use(httpMetricsMiddleware);

// Advanced traffic shaping: token bucket per endpoint, prioritization, and
// backpressure (429 + Retry-After, cached-data degradation) (#traffic-shaping).
app.use(trafficShaper);

// Mirror safe requests to the canary when SHADOW_TARGET_URL is set (#936)
app.use(createTrafficShadowMiddleware());

// Reject new incoming requests during graceful shutdown (#701)
app.use(shutdownMiddleware);

// Capacity planning: sample load, alert above 80% capacity, emit scale
// recommendations (#traffic-shaping).
app.use(capacityPlanner.middleware());

// Security headers
app.use(helmet());

// Interactive API explorer (Swagger UI) and OpenAPI 3.0 spec (#api-docs).
// Mounted before rate limiting so the explorer assets are always reachable.
app.use("/api/docs", apiDocsRouter);

// Distributed tracing ÔÇö creates per-request OTel spans, injects X-Trace-Id and X-Correlation-Id
app.use(tracingMiddleware);
// #766: gzip/deflate compress responses over 1KB (analytics payloads, CSV/JSON
// exports, etc). Clients can opt out with `x-no-compression` for debugging.
app.use(
  compression({
    threshold: 1024,
    filter: (req, res) => {
      if (req.headers["x-no-compression"]) return false;
      return compression.filter(req, res);
    },
  })
);

const corsPreflightMaxAge = parseInt(process.env.CORS_PREFLIGHT_MAX_AGE ?? "86400", 10);

// #276: env-driven CORS origin. resolveCorsOrigin validates the value
// (rejects malformed URLs, rejects '*' in production), and refuses to
// start when FRONTEND_ORIGIN is unset in production so a misconfigured
// deployment can never silently open the policy to all origins.
const corsOrigin = resolveCorsOrigin();
logger.info("CORS origin configured", { origin: corsOrigin });
app.use(
  cors({
    origin: corsOrigin,
    methods: ["GET", "POST", "PATCH"],
    maxAge: Number.isNaN(corsPreflightMaxAge) ? 86400 : corsPreflightMaxAge,
  })
);

const RATE_LIMIT_WINDOW_MS = parseInt(process.env.RATE_LIMIT_WINDOW_MS ?? "60000");
const RATE_LIMIT_WRITE_WINDOW_MS = parseInt(process.env.RATE_LIMIT_WRITE_WINDOW_MS ?? "60000");
const RATE_LIMIT_SIMULATE_WINDOW_MS = parseInt(
  process.env.RATE_LIMIT_SIMULATE_WINDOW_MS ?? process.env.RATE_LIMIT_WINDOW_MS ?? "60000"
);

// Public rate limiter: 100 req / 1 min per IP (skips /api/health)
// Authenticated rate limiter: 1000 req / 1 min per API key
const generalLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: (req) => {
    if (req.headers["x-api-key"]) {
      return parseInt(process.env.RATE_LIMIT_AUTH_MAX ?? "1000");
    }
    return parseInt(process.env.RATE_LIMIT_MAX ?? "100");
  },
  keyGenerator: (req) => req.headers["x-api-key"] || ipKeyGenerator(req.ip),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    // Record the blocked request before responding
    const apiKey = req.headers["x-api-key"];
    if (apiKey) recordApiKeyRequest(apiKey, true);

    logger.warn("Rate limit exceeded", {
      ip: req.ip,
      path: req.originalUrl,
      method: req.method,
      apiKey: apiKey ? "present" : "none",
    });
    res.set("Retry-After", String(Math.ceil(RATE_LIMIT_WINDOW_MS / 1000)));
    sendError(res, 429, "too_many_requests", "Too many requests, please try again later.");
  },
  skip: (req) =>
    req.path === "/api/v1/health" ||
    req.path === "/api/health" ||
    req.path === "/health" ||
    req.path === "/ready",
});

// Write limiter: 10 req / configurable window per IP
const writeLimiter = rateLimit({
  windowMs: RATE_LIMIT_WRITE_WINDOW_MS,
  max: parseInt(process.env.RATE_LIMIT_WRITE_MAX ?? "10"),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    logger.warn("Write rate limit exceeded", {
      ip: req.ip,
      path: req.originalUrl,
      method: req.method,
    });
    res.set("Retry-After", String(Math.ceil(RATE_LIMIT_WRITE_WINDOW_MS / 1000)));
    sendError(res, 429, "too_many_requests", "Too many write requests, please slow down.");
  },
});

// Read limiter for analytics/history endpoints (#394): tighter than the
// general limiter to prevent large DB scans at arbitrary scale.
// Default: 30 req / 1 min per IP (env: RATE_LIMIT_READ_MAX).
const readLimiter = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS ?? "60000"),
  max: parseInt(process.env.RATE_LIMIT_READ_MAX ?? "30"),
  keyGenerator: (req) => req.headers["x-api-key"] || ipKeyGenerator(req.ip),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    logger.warn("Read rate limit exceeded", {
      ip: req.ip,
      path: req.originalUrl,
      method: req.method,
      apiKey: req.headers["x-api-key"] ? "present" : "none",
    });
    res.set("Retry-After", "60");
    sendError(res, 429, "too_many_requests", "Too many requests, please try again later.");
  },
});

// Simulation calls hit Soroban RPC and can be expensive even though they do not
// submit a transaction, so tune them independently from ordinary reads/writes.
const simulateLimiter = rateLimit({
  windowMs: RATE_LIMIT_SIMULATE_WINDOW_MS,
  max: parseInt(process.env.RATE_LIMIT_SIMULATE_MAX ?? "20"),
  keyGenerator: (req) => req.headers["x-api-key"] || ipKeyGenerator(req.ip),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    logger.warn("Simulation rate limit exceeded", {
      ip: req.ip,
      path: req.originalUrl,
      method: req.method,
      apiKey: req.headers["x-api-key"] ? "present" : "none",
    });
    res.set("Retry-After", String(Math.ceil(RATE_LIMIT_SIMULATE_WINDOW_MS / 1000)));
    sendError(res, 429, "too_many_requests", "Too many simulation requests, please slow down.");
  },
});

app.use(generalLimiter);

// Log deprecated-version usage for partner migration tracking (#api-versioning).
app.use(deprecationTrackingMiddleware());

// #608: Track per-API-key request counts for the rate-limit dashboard.
// Only records authenticated (keyed) requests that were not blocked by the
// limiter above (blocked requests are recorded in the limiter's handler).
app.use((req, _res, next) => {
  const apiKey = req.headers["x-api-key"];
  if (apiKey) recordApiKeyRequest(apiKey, false);
  next();
});

// Global max request body size ÔÇö configurable via env, defaults to prior hardcoded value.
const MAX_REQUEST_BODY_SIZE = process.env.MAX_REQUEST_BODY_SIZE ?? "10kb";
// `verify` stashes the raw request bytes on every request (cheap ÔÇö the
// buffer is already in memory from parsing). Routes that need to verify an
// HMAC signature over the exact bytes the sender signed (e.g.
// routes/marketplaces/opensea.js) read req.rawBody instead of re-serializing
// req.body, which would not byte-for-byte match the original payload.
app.use(
  express.json({
    limit: MAX_REQUEST_BODY_SIZE,
    verify: (req, _res, buf) => {
      req.rawBody = buf.toString("utf8");
    },
  })
);

// Attach X-API-Version header to all versioned responses
app.use("/api/v1", (_req, res, next) => {
  res.set("X-API-Version", "v1");
  next();
});

// Attach X-API-Version header to all versioned responses (v1, v2, v3).
app.use("/api", (_req, res, next) => {
  res.set("X-API-Version", res.get("X-API-Version") || "v3");
  next();
});

// Attach RBAC role to every request (#572)
app.use(attachRole);
app.use(attachRbacIdentity);

// Resolve feature flags for every request (#1075)
app.use(attachFeatureFlags);

// Enforce Content-Type: application/json on POST requests
app.use((req, res, next) => {
  if (req.method === "POST" && !req.is("application/json")) {
    return sendError(res, 415, "unsupported_media_type", "Content-Type must be application/json");
  }
  next();
});

// Enforce request complexity limits before expensive downstream processing (#892)
app.use(requestComplexityMiddleware());

// Per-request timeout middleware
const REQUEST_TIMEOUT_MS = parseInt(process.env.REQUEST_TIMEOUT_MS ?? "30000");
app.use((req, res, next) => {
  const timer = setTimeout(() => {
    if (!res.headersSent) {
      sendError(res, 503, "request_timeout", "Request timed out. Please try again later.");
    }
  }, REQUEST_TIMEOUT_MS);
  res.on("finish", () => clearTimeout(timer));
  res.on("close", () => clearTimeout(timer));
  next();
});

// Apply write limiter to mutating endpoints
app.use("/api/v1/initialize", writeLimiter);
app.use("/api/v1/distribute", writeLimiter);
app.use("/api/v1/batch-distribute", writeLimiter);
app.use("/api/v1/secondary-royalty", writeLimiter);
app.use("/api/v1/webhooks", writeLimiter);
app.use("/api/v1/onboarding", writeLimiter);
app.use("/api/v1/simulate", simulateLimiter);
app.use("/api/v1/accounting", writeLimiter);

// Apply read limiter to high-fan-out query endpoints (#394 ÔÇö MEDIUM-16)
app.use("/api/v1/analytics", readLimiter);
app.use("/api/v1/history", readLimiter);
app.use("/api/v1/archive", readLimiter);
app.use("/api/v1/audit", readLimiter);

// Ed25519 signature verification on all write endpoints (#392).
// Set SIGNATURE_VERIFICATION_ENABLED=false to log-only during rollout.
app.use("/api/v1/initialize", verifySignatureMiddleware);
app.use("/api/v1/distribute", verifySignatureMiddleware);
app.use("/api/v1/batch-distribute", verifySignatureMiddleware);
app.use("/api/v1/secondary-royalty", verifySignatureMiddleware);

app.use("/api/v1/initialize", initializeRouter);
app.use("/api/v1/distribute", distributeRouter);
app.use("/api/v1/batch-distribute", batchDistributeRouter);
app.use("/api/v1/collaborators", collaboratorsRouter);
app.use("/api/v1/secondary-royalty", secondaryRoyaltyRouter);
app.use("/api/v1/simulate", simulateRouter);
app.use("/api/v1/onboarding", onboardingRouter);
app.use("/api/v1", historyRouter);
app.use("/api/v1", webhooksRouter);
app.use("/api/v1/analytics/forecast", readLimiter);
app.use("/api/v1/analytics/forecast", forecastRouter);
// AI-powered earnings forecast with 30/60/90-day predictions (#1037)
app.use("/api/v1/analytics/forecast-model", readLimiter);
app.use("/api/v1/analytics/forecast-model", forecastModelRouter);
app.use("/api/v1", analyticsRouter);
// Collaborator performance benchmarking (#952)
app.use("/api/v1/analytics/benchmarking", benchmarkingRouter);
// Advanced token economics & vesting analytics (#1062)
app.use("/api/v1/tokenomics", readLimiter);
app.use("/api/v1/tokenomics", tokenomicsRouter);
// Contract upgrades build `update_wasm` transactions (#1127). Scoped to POST on
// the upgrade paths so the read-only contract routes (GET /state, /info,
// /balance/:id, /version/:id, …) keep the general limit.
app.post(["/api/v1/contract/upgrade", "/api/v1/contract/upgrade/*"], writeLimiter);
app.use("/api/v1/contract", contractRouter);
app.use("/api/v1/health", healthRouter);
app.use(livenessRouter);
app.use("/api/v1/preferences", preferencesRouter);
app.use("/api/v1/templates", templatesRouter);
app.use("/api/v1/contract-templates", contractTemplatesRouter);
app.use("/api/v1", emailDigestRouter);
app.use("/api/v1/disputes", writeLimiter);
app.use("/api/v1/disputes", disputesRouter);
app.use("/api/v1/referrals", writeLimiter);
app.use("/api/v1/referrals", referralsRouter);
app.use("/metrics", metricsRouter);
app.use("/api/v1/metrics", metricsRouter);
app.use("/api/v1/observability", applicationLogsRouter);

// Contributor performance rankings (#586)
app.use("/api/v1/ranking", rankingRouter);

// Contributor tiers (#589)
app.use("/api/v1/tiers", tiersRouter);

// Plugin management (#998)
app.use("/api/v1/plugins", pluginsRouter);

// API documentation (#587)
app.use("/api/docs", docsRouter);
app.use("/api/v1/docs", docsRouter);

// CSV bulk import (#597)
app.use("/api/v1/csv-import", csvImportRouter);

// QuickBooks accounting sync (#940)
app.use("/api/v1/accounting/quickbooks", quickbooksRouter);

// Contributor tax information (#595)
app.use("/api/v1/contributor-tax", contributorTaxRouter);

// Real-time notifications (#594)
app.use("/api/v1/notifications", notificationsRouter);
app.use("/api/v1/notifications/preferences", granularPreferencesRouter);

// SMS notification preferences (#927)
app.use("/api/v1/notifications/sms", smsPreferencesRouter);

// Stripe fiat payout integration (#924)
app.use("/api/v1/payments/stripe", writeLimiter);
app.use("/api/v1/payments/stripe", stripeRouter);

// Payment hold/release system (#596)
app.use("/api/v1/payment-holds", writeLimiter);
app.use("/api/v1/payment-holds", paymentHoldsRouter);

// Contributor earnings history (#564)
app.use("/api/v1", earningsHistoryRouter);

// Contract state snapshots (#613)
app.use("/api/v1/snapshots", snapshotRouter);

// Contributor communication history (#612)
app.use("/api/v1/communications", communicationsRouter);

// Email template management (SendGrid migration)
app.use("/api/v1/communications/email-templates", emailTemplatesRouter);

// SendGrid event webhook (delivery, bounce, complaint tracking)
app.use("/api/v1/webhooks/sendgrid", sendgridWebhookRouter);

// API version discovery (#676)
app.use("/api/v1/version", versionRouter);

// Transaction finality tracking (#finality)
app.use("/api/v1/transactions", transactionFinalityRouter);

// Compliance and regulatory reporting (#997)
app.use("/api/v1/compliance", complianceRouter);

// Advanced fraud detection and anomaly scoring (#1042)
app.use("/api/v1/security/fraud-alerts", readLimiter);
app.use("/api/v1/security/fraud-alerts", fraudAlertsRouter);

// OpenSea marketplace webhook integration (#928)
app.use("/api/v1/marketplaces/opensea", writeLimiter);
app.use("/api/v1/marketplaces/opensea", openseaRouter);

// Salesforce CRM integration (#939)
app.use("/api/v1/crm/salesforce", salesforceRouter);

// HubSpot CRM integration (#946)
app.use("/api/v1/crm/hubspot", hubspotRouter);

// Collaborator reputation and trust score system (#962)
app.use("/api/v1/reputation", reputationRouter);

// Advanced search API (#971)
app.use("/api/v1/search", searchRouter);

// Zero-knowledge proof privacy system (#972)
app.use("/api/v1/zk-privacy", zkPrivacyRouter);

// Decentralized governance on Snapshot (#995)
app.use("/api/v1/governance", governanceSnapshotRouter);

// Batch payment scheduling (#991)
app.use("/api/v1/schedules", writeLimiter);
app.use("/api/v1/batch", writeLimiter);
app.use("/api/v1/schedules", schedulesRouter);
app.use("/api/v1/batch", batchRouter);
app.use("/api/v1/automation", automationRouter);

// Cross-chain liquidity pool integration (#cross-chain)
app.use("/api/v1/cross-chain", writeLimiter);
app.use("/api/v1/cross-chain", crossChainRouter);

// Advanced feature flags and gradual rollout (#1075)
app.use("/api/v1/feature-flags", featureFlagsRouter);

// Web3 identity — ENS + Lens (#992)
app.use("/api/v1/identity", identityRouter);

// Contract backup and disaster recovery (#993)
app.use("/api/v1/backup", writeLimiter);
app.use("/api/v1/backup", backupRouter);

// Event sourcing and CQRS (#1066)
app.use("/api/v1/events", eventsRouter);
app.use("/api/v1/commands", writeLimiter);
app.use("/api/v1/commands", commandsRouter);

// Rights Management System
app.use("/api/v1/rights", writeLimiter);
app.use("/api/v1/rights", rightsRouter);

// DAO Treasury Management (#1076)
app.use("/api/v1/treasury", writeLimiter);
app.use("/api/v1/treasury", treasuryRouter);

// Environmental impact tracking and carbon offsets (#1064)
app.use("/api/v1/carbon", writeLimiter);
app.use("/api/v1", carbonRouter);

// Admin operations (separate from /api/v1; protected by ADMIN_ROTATE_TOKEN)
const RATE_LIMIT_ADMIN_WINDOW_MS = 60_000;
const adminLimiter = rateLimit({
  windowMs: RATE_LIMIT_ADMIN_WINDOW_MS,
  max: parseInt(process.env.RATE_LIMIT_ADMIN_MAX ?? "5"),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    logger.warn("Admin rate limit exceeded", {
      ip: req.ip,
      path: req.originalUrl,
      method: req.method,
    });
    res.set("Retry-After", String(Math.ceil(RATE_LIMIT_ADMIN_WINDOW_MS / 1000)));
    sendError(res, 429, "too_many_requests", "Too many admin requests, please slow down.");
  },
});
app.use("/admin", adminLimiter);
app.use("/admin/audit-trail", auditTrailRouter);
app.use("/admin/permissions", permissionsRouter);
app.use("/admin", adminRouter);
app.use("/admin/api-keys", adminLimiter);
app.use("/admin/api-keys", adminApiKeysRouter);

// Partner API with metering and rate limiting (#996)
app.use("/api/v1/partner", apiKeyAuth(), meterApiCall(), partnerRateLimit(), partnerApiRouter);

// Legacy /api/* redirect to /api/v1/* — routes under /api/v1/* are canonical
app.use("/api", (req, res) => {
  res.set("Deprecation", "true");
  res.set("Sunset", new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toUTCString());
  res.set("Link", `</api/v3${req.url}>; rel="successor-version"`);
  res.redirect(308, `/api/v3${req.url}`);
});

// Any request that didn't match a route above gets the standard error shape
// instead of Express's default HTML 404 page (#662).
app.use(notFoundHandler);

// Central error handler ÔÇö must be mounted last.
app.use(errorHandler);

/**
 * Start the HTTP server and all background schedulers.
 *
 * Task 1 (commit 44280e906): boot the Express app, GraphQL endpoints,
 * WebSocket server and background jobs. Validates the configured PORT and
 * logs the listen event with full timestamp/severity context (#1556, #1557).
 */
async function startServer() {
  const rawPort = process.env.PORT ?? "3001";
  const PORT = Number.parseInt(rawPort, 10);
  if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) {
    throw new Error(`Invalid PORT value: ${rawPort}`);
  }
  let l1WarmingInterval = null;
  let l2WarmingInterval = null;
  const server = app.listen(PORT, () => {
    logger.info(`API listening on http://localhost:${PORT}`, {
      timestamp: new Date().toISOString(),
      severity: "info",
      port: PORT,
    });
  });

  // GraphQL API with subscriptions (#809, #969)
  await setupGraphQL(app, "/api/v1/graphql", server);

  // GraphQL is also exposed under the current version prefix (#api-versioning).
  await setupGraphQL(app, "/api/v3/graphql", server);

  // Initialize WebSocket for real-time notifications (#594)
  const wss = initializeWebSocket(server);

  // Start the snapshot scheduler (#613)
  const snapshotScheduler = startSnapshotScheduler();

  // Start the webhook retry scheduler (#743)
  const webhookRetryScheduler = startWebhookRetryScheduler();

  // Start the finality cleanup scheduler (#finality)
  const finalityCleanupScheduler = startFinalityCleanupScheduler();

  // Start the payment schedule job (#599)
  const paymentScheduleJob = startPaymentScheduleJob();

  // Start the distribution scheduler (#991)
  const distributionScheduler = startDistributionScheduler();

  // Start the contract backup scheduler (#993)
  const backupScheduler = startBackupScheduler();

  const metricsPusher = createMetricsPusher();
  metricsPusher.start();

  // #935: pool balance gauge reads the database at scrape time.
  setSecondaryRoyaltyPoolSource(getPendingRoyaltyPools);

  // #938: periodic hash-chain verification.
  const auditTrailVerifier = startAuditTrailVerifier();

  // #1215: retention runs on its own schedule and prunes at startup, even if
  // verification is disabled or never started.
  const auditTrailRetentionScheduler = startRetentionScheduler();

  // Start capacity planning monitor (#traffic-shaping).
  capacityPlanner.start();

  // Start weekly email digest scheduler if email is configured
  let digestInterval = null;
  if (isEmailConfigured()) {
    const DIGEST_CHECK_INTERVAL_MS = parseInt(process.env.DIGEST_CHECK_INTERVAL_MS ?? "60000", 10);
    digestInterval = setInterval(async () => {
      try {
        const result = await sendWeeklyDigests();
        if (result.sent > 0 || result.failed > 0) {
          logger.info("Weekly digest run completed", result);
        }
      } catch (error) {
        logger.error("Weekly digest scheduler error", { error: error.message });
      }
    }, DIGEST_CHECK_INTERVAL_MS);
    digestInterval.unref();
    logger.info("Weekly email digest scheduler started", { intervalMs: DIGEST_CHECK_INTERVAL_MS });
  } else {
    logger.info("Email not configured; weekly digest scheduler disabled");
  }

  // Prevent hung connections from exhausting the connection pool
  server.keepAliveTimeout = parseInt(process.env.KEEP_ALIVE_TIMEOUT_MS ?? "35000");
  server.headersTimeout = parseInt(process.env.HEADERS_TIMEOUT_MS ?? "40000");

  const handleShutdown = createGracefulShutdownHandler({
    server,
    closeDatabase,
    logger,
    closeWebSocket: () => {
      if (wss) {
        wss.close();
        logger.info("WebSocket server closed");
      }
    },
    onShutdown: () => {
      stopAllTracking();
      if (digestInterval) {
        clearInterval(digestInterval);
        digestInterval = null;
      }
      if (snapshotScheduler) {
        snapshotScheduler.stop();
      }
      if (webhookRetryScheduler) {
        webhookRetryScheduler.stop();
      }
      if (finalityCleanupScheduler) {
        finalityCleanupScheduler.stop();
      }
      if (distributionScheduler) {
        distributionScheduler.stop();
      }
      if (backupScheduler) {
        backupScheduler.stop();
      }
      if (paymentScheduleJob) {
        paymentScheduleJob.stop();
      }
      metricsPusher.stop();
      capacityPlanner.stop();
      if (auditTrailVerifier) {
        auditTrailVerifier.stop();
      }
      if (auditTrailRetentionScheduler) {
        auditTrailRetentionScheduler.stop();
      }
      closeAuditTrail();
      if (l1WarmingInterval) {
        clearInterval(l1WarmingInterval);
      }
      if (l2WarmingInterval) {
        clearInterval(l2WarmingInterval);
      }
      if (typeof stopDeprecationTracking === "function") {
        stopDeprecationTracking();
      }
      // Cancel all pending collaborator cache-warm timers (#1143)
      clearWarmTimers();
    },
  });

  process.once("SIGTERM", () => handleShutdown("SIGTERM"));
  process.once("SIGINT", () => handleShutdown("SIGINT"));
}

startServer().catch((error) => {
  logger.error("Failed to start server", {
    hook: "startServer",
    error: error.message,
    stack: error.stack,
  });
  process.exit(1);
});
