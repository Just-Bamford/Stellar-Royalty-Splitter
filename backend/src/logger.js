// Structured logger (#278).
//
// Winston-backed JSON logger with env-driven log level. Levels:
// error < warn < info < debug. Production deployments typically run
// at `info`; bumping to `debug` in dev surfaces request/response
// shapes without code changes.
//
// Invalid `LOG_LEVEL` values fall back to `info` (and log a warning
// once on boot) so a typo can't silence the whole app.

import winston from "winston";
import TransportStream from "winston-transport";
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import { appendApplicationLog } from "./database/application-logs.js";

export const asyncLocalStorage = new AsyncLocalStorage();

const VALID_LEVELS = ["error", "warn", "info", "debug"];
const DEFAULT_LEVEL = "info";

// Resolve the log file path eagerly so the directory/file exist before the
// first log write during startup (#1556).
export const LOG_FILE_PATH = path.resolve(
  process.env.LOG_FILE_PATH ?? path.join(process.cwd(), "logs", "app.log"),
);

function ensureLogFileReady(filePath = LOG_FILE_PATH) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, "");
    }
    return true;
  } catch (err) {
    // Never crash the app because of a log file problem; fall back to console.
    console.error(
      `[logger] Failed to initialize log file at ${filePath}: ${err?.message ?? err}`,
    );
    return false;
  }
}

const logFileReady = ensureLogFileReady();

export function resolveLevel(rawLevel = process.env.LOG_LEVEL) {
  if (!rawLevel) return DEFAULT_LEVEL;
  const lc = String(rawLevel).toLowerCase();
  if (VALID_LEVELS.includes(lc)) return lc;
  return DEFAULT_LEVEL;
}

const resolvedLevel = resolveLevel();

const correlationIdFormat = winston.format((info) => {
  const store = asyncLocalStorage.getStore();
  if (store && store.correlationId) {
    info.correlationId = store.correlationId;
  }
  return info;
});

// Guarantee every entry carries a full ISO timestamp and severity level.
const ensureTimestampAndLevel = winston.format((info) => {
  if (!info.timestamp) {
    info.timestamp = new Date().toISOString();
  }
  if (!info.level) {
    info.level = "info";
  }
  return info;
});

class CentralizedLogTransport extends TransportStream {
  log(info, callback) {
    setImmediate(() => this.emit("logged", info));
    const { level, message, correlationId, requestId, timestamp, ...metadata } = info;
    try {
      appendApplicationLog({
        level,
        message,
        correlationId: correlationId ?? null,
        requestId: requestId ?? null,
        service: process.env.LOG_SERVICE_NAME ?? "api",
        metadata: { ...metadata, timestamp },
      });
    } catch (err) {
      // Database may not be initialized yet during early startup (#1556).
      // Never drop the log or throw — fall back to console.
      console.error(
        JSON.stringify({
          level,
          message,
          timestamp: timestamp ?? new Date().toISOString(),
          correlationId: correlationId ?? null,
          requestId: requestId ?? null,
          fallback: "console",
          error: err?.message ?? String(err),
        }),
      );
    }
    callback();
  }
}

const transports = [new winston.transports.Console()];
if (logFileReady) {
  transports.push(new winston.transports.File({ filename: LOG_FILE_PATH }));
}
transports.push(new CentralizedLogTransport());

const logger = winston.createLogger({
  level: resolvedLevel,
  format: winston.format.combine(
    correlationIdFormat(),
    ensureTimestampAndLevel(),
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json(),
  ),
  transports,
});

// Helper for tests: flush pending transports and read the log file contents.
export async function flushLogs() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => {
    let pending = 0;
    for (const transport of logger.transports) {
      if (typeof transport.flush === "function") {
        pending += 1;
        transport.flush(() => {
          pending -= 1;
          if (pending === 0) resolve();
        });
      }
    }
    if (pending === 0) resolve();
  });
}

export function readLogFile(filePath = LOG_FILE_PATH) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

// Surface invalid LOG_LEVEL once on boot so misconfig is visible.
if (
  process.env.LOG_LEVEL &&
  resolvedLevel !== String(process.env.LOG_LEVEL).toLowerCase()
) {
  logger.warn(
    `Invalid LOG_LEVEL '${process.env.LOG_LEVEL}' — falling back to '${DEFAULT_LEVEL}'. Valid values: ${VALID_LEVELS.join(", ")}.`,
  );
}

export { VALID_LEVELS };

export default logger;
