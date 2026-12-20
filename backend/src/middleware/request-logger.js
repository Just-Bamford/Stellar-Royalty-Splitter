import { randomUUID } from "crypto";
import logger, { asyncLocalStorage } from "../logger.js";

// Headers whose values must never appear in logs.
const REDACTED_HEADERS = new Set([
  "authorization",
  "x-api-key",
  "cookie",
  "set-cookie",
  "x-secret",
  "x-private-key",
]);

// Requests or responses at or above this size are flagged `largePayload`
// so they can be filtered for (#1599).
const LARGE_PAYLOAD_BYTES = parseInt(process.env.LOG_LARGE_PAYLOAD_BYTES ?? "1048576", 10);

// Sanitise request headers so sensitive values are replaced with "[redacted]".
function safeHeaders(headers) {
  const safe = {};
  for (const [name, value] of Object.entries(headers)) {
    safe[name] = REDACTED_HEADERS.has(name.toLowerCase()) ? "[redacted]" : value;
  }
  return safe;
}

function resolveRequestId(incoming) {
  return typeof incoming === "string" && incoming.trim().length > 0
    ? incoming.trim().slice(0, 128)
    : randomUUID();
}

function byteLength(chunk, encoding) {
  if (!chunk || typeof chunk === "function") return 0;
  if (chunk instanceof Uint8Array) return chunk.length;
  return Buffer.byteLength(String(chunk), typeof encoding === "string" ? encoding : "utf8");
}

function requestBytes(req) {
  const declared = parseInt(req.headers["content-length"] ?? "", 10);
  return Number.isFinite(declared) && declared >= 0 ? declared : 0;
}

// `req.user` is set by the RBAC middleware (`attachRole`).
function resolveIdentity(req) {
  return {
    userId: req.user?.id ?? null,
    walletAddress: req.user?.walletAddress ?? req.walletAddress ?? null,
  };
}

/**
 * Structured request logging middleware (#673, #1599).
 *
 * Assigns a request ID (honouring a trusted upstream `X-Request-Id`, trimmed
 * to 128 chars to prevent log injection), echoes it on the response, and runs
 * the rest of the request inside an AsyncLocalStorage context so every log
 * line emitted while handling the request carries the same `requestId`.
 *
 * On finish it logs method, path, status, duration (ms), request/response
 * sizes (bytes) and the caller's user ID / wallet when authenticated.
 * 5xx responses log at `error`, 4xx at `warn`, everything else at `info`.
 */
export function requestLogger(req, res, next) {
  const start = process.hrtime.bigint();
  const requestId = resolveRequestId(req.headers["x-request-id"]);

  req.requestId = requestId;
  res.setHeader("X-Request-Id", requestId);

  let responseBytes = 0;
  const originalWrite = res.write;
  const originalEnd = res.end;
  res.write = function write(chunk, encoding, cb) {
    responseBytes += byteLength(chunk, encoding);
    return originalWrite.call(this, chunk, encoding, cb);
  };
  res.end = function end(chunk, encoding, cb) {
    responseBytes += byteLength(chunk, encoding);
    return originalEnd.call(this, chunk, encoding, cb);
  };

  res.on("finish", () => {
    const duration = Number(process.hrtime.bigint() - start) / 1e6;
    const bytesIn = requestBytes(req);
    const { userId, walletAddress } = resolveIdentity(req);
    const entry = {
      requestId,
      method: req.method,
      path: req.originalUrl,
      status: res.statusCode,
      duration: Math.round(duration * 100) / 100,
      requestBytes: bytesIn,
      responseBytes,
    };
    if (userId != null) entry.userId = userId;
    if (walletAddress != null) entry.walletAddress = walletAddress;
    if (bytesIn >= LARGE_PAYLOAD_BYTES || responseBytes >= LARGE_PAYLOAD_BYTES) {
      entry.largePayload = true;
    }

    const level = res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info";
    logger[level]("request completed", entry);
  });

  asyncLocalStorage.run({ ...(asyncLocalStorage.getStore() ?? {}), requestId }, next);
}

/**
 * Copy the authenticated identity into the request's log context so every
 * log line emitted after authentication includes `userId` / `walletAddress`.
 * Mount after the middleware that sets `req.user`.
 */
export function attachLogIdentity(req, _res, next) {
  const store = asyncLocalStorage.getStore();
  if (store) {
    const { userId, walletAddress } = resolveIdentity(req);
    if (userId != null) store.userId = userId;
    if (walletAddress != null) store.walletAddress = walletAddress;
  }
  next();
}

export { safeHeaders };
