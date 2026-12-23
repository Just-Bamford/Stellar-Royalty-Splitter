/**
 * SQLite connection pool for concurrent request handling (#763, #1603).
 *
 * better-sqlite3 is synchronous and single-connection. Under load,
 * concurrent requests queue behind a single lock. This module wraps
 * connections with a lightweight async-queue so callers can await
 * database work without Node's event loop stalling.
 *
 * Design:
 *   - Up to `maxSize` `better-sqlite3` connections share the same WAL file.
 *   - `minIdle` connections are opened eagerly; the rest are opened on demand.
 *   - Each `acquire()` checks out a connection or waits in a FIFO queue,
 *     rejecting after `acquireTimeoutMs`.
 *   - Connections idle for longer than `idleTimeoutMs` are closed (down to
 *     `minIdle`) so a burst does not hold file handles forever.
 *   - Connections held longer than `maxHoldMs` are logged on release so
 *     leaked/slow checkouts are visible.
 *   - Usage percentage (active / maxSize) and its peak are exposed via
 *     `getMetrics()`; crossing `usageWarnPercent` logs a warning.
 *   - Pool drains gracefully on shutdown: no new acquires; in-flight work completes.
 *
 * Configuration (env):
 *   SQLITE_POOL_SIZE               fixed pool size, clamped to 10–50
 *   SQLITE_POOL_EXPECTED_RPS       size from expected load when SQLITE_POOL_SIZE is unset
 *   SQLITE_POOL_AVG_QUERY_MS       average connection hold time used with EXPECTED_RPS (default 5)
 *   SQLITE_POOL_MIN_IDLE           connections kept open when idle (default 2)
 *   SQLITE_POOL_IDLE_TIMEOUT_MS    idle connection lifetime (default 600000 = 10 min)
 *   SQLITE_POOL_MAX_HOLD_MS        checkout duration that triggers a warning (default 30000)
 *   SQLITE_CONNECTION_TIMEOUT_MS   max wait for a free connection (default 5000)
 */

import Database from "better-sqlite3";
import path from "path";
import { fileURLToPath } from "url";
import logger from "../logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const MIN_POOL_SIZE = 10;
export const MAX_POOL_SIZE = 50;
export const DEFAULT_POOL_SIZE = 10;
// Size the pool so steady-state usage sits at or below this fraction.
const TARGET_UTILISATION = 0.8;

function intOr(raw, fallback) {
  const n = parseInt(raw ?? "", 10);
  return Number.isFinite(n) ? n : fallback;
}

function clampSize(n) {
  return Math.min(MAX_POOL_SIZE, Math.max(MIN_POOL_SIZE, n));
}

/**
 * Resolve the pool size from configuration.
 *
 * An explicit `SQLITE_POOL_SIZE` wins. Otherwise, when an expected request
 * rate is given, Little's law (concurrency = rate × hold time) sizes the
 * pool so that load keeps usage at or below 80%. Always clamped to 10–50.
 */
export function resolvePoolSize(env = process.env) {
  const explicit = intOr(env.SQLITE_POOL_SIZE, NaN);
  if (Number.isFinite(explicit)) return clampSize(explicit);

  const rps = intOr(env.SQLITE_POOL_EXPECTED_RPS, NaN);
  if (Number.isFinite(rps) && rps > 0) {
    const holdMs = Math.max(1, intOr(env.SQLITE_POOL_AVG_QUERY_MS, 5));
    const concurrency = (rps * holdMs) / 1000;
    return clampSize(Math.ceil(concurrency / TARGET_UTILISATION));
  }

  return DEFAULT_POOL_SIZE;
}

export function resolvePoolConfig(env = process.env) {
  const maxSize = resolvePoolSize(env);
  return {
    maxSize,
    minIdle: Math.min(maxSize, Math.max(0, intOr(env.SQLITE_POOL_MIN_IDLE, 2))),
    idleTimeoutMs: Math.max(1, intOr(env.SQLITE_POOL_IDLE_TIMEOUT_MS, 10 * 60_000)),
    maxHoldMs: Math.max(1, intOr(env.SQLITE_POOL_MAX_HOLD_MS, 30_000)),
    acquireTimeoutMs: Math.max(1, intOr(env.SQLITE_CONNECTION_TIMEOUT_MS, 5000)),
    usageWarnPercent: 80,
    dbPath: env.DATABASE_PATH ?? path.join(__dirname, "..", "..", "audit.db"),
  };
}

function applyPragmas(conn) {
  conn.pragma("journal_mode = WAL");
  conn.pragma("synchronous = NORMAL");
  conn.pragma("cache_size = -16000");
  conn.pragma("foreign_keys = ON");
  conn.pragma("temp_store = MEMORY");
}

function closeQuietly(conn, checkpoint = false) {
  try {
    if (checkpoint) conn.pragma("wal_checkpoint(TRUNCATE)");
    conn.close();
  } catch (_) { /* best-effort */ }
}

export class SqlitePool {
  #config;
  #connections = new Set();
  // Idle connections with the time they were returned, most recent last.
  #available = [];
  #checkedOut = new Map();
  #waiters = [];
  #draining = false;
  #reaper = null;
  #aboveWarn = false;

  /** Pool utilisation metrics */
  metrics = {
    poolSize: 0,
    activeConnections: 0,
    queueLength: 0,
    totalWaitMs: 0,
    timeouts: 0,
    acquires: 0,
    created: 0,
    idleClosed: 0,
    longHolds: 0,
    peakActive: 0,
  };

  constructor(config = resolvePoolConfig()) {
    this.#config = config;
    this.metrics.poolSize = config.maxSize;
    this.#openIdle(config.minIdle);
    this.#startReaper();
    logger.info(
      `SQLite connection pool initialised: size=${config.maxSize} minIdle=${config.minIdle} ` +
        `idleTimeout=${config.idleTimeoutMs}ms acquireTimeout=${config.acquireTimeoutMs}ms`,
    );
  }

  get config() {
    return { ...this.#config };
  }

  #open() {
    const conn = new Database(this.#config.dbPath);
    applyPragmas(conn);
    this.#connections.add(conn);
    this.metrics.created++;
    return conn;
  }

  #openIdle(count) {
    const now = Date.now();
    for (let i = 0; i < count; i++) this.#available.push({ conn: this.#open(), since: now });
  }

  #startReaper() {
    const interval = Math.min(60_000, Math.max(10, Math.floor(this.#config.idleTimeoutMs / 2)));
    this.#reaper = setInterval(() => this.reapIdle(), interval);
    this.#reaper.unref?.();
  }

  #stopReaper() {
    if (this.#reaper) clearInterval(this.#reaper);
    this.#reaper = null;
  }

  #checkOut(conn) {
    this.#checkedOut.set(conn, Date.now());
    this.metrics.activeConnections++;
    if (this.metrics.activeConnections > this.metrics.peakActive) {
      this.metrics.peakActive = this.metrics.activeConnections;
    }
    this.#trackUsage();
    return conn;
  }

  #trackUsage() {
    const usage = this.#usagePercent(this.metrics.activeConnections);
    if (usage >= this.#config.usageWarnPercent && !this.#aboveWarn) {
      this.#aboveWarn = true;
      logger.warn("SQLite pool usage high", {
        usagePercent: usage,
        activeConnections: this.metrics.activeConnections,
        poolSize: this.#config.maxSize,
        queueLength: this.metrics.queueLength,
      });
    } else if (usage < this.#config.usageWarnPercent && this.#aboveWarn) {
      this.#aboveWarn = false;
    }
  }

  #usagePercent(active) {
    return Math.round((active / this.#config.maxSize) * 1000) / 10;
  }

  /**
   * Acquire a connection. Resolves immediately if one is free (opening a new
   * one when below `maxSize`), otherwise queues and resolves when a
   * connection becomes available, or rejects after `acquireTimeoutMs`.
   */
  acquire() {
    if (this.#draining) {
      return Promise.reject(new Error("Pool is draining — no new connections accepted"));
    }

    this.metrics.acquires++;

    if (this.#available.length > 0) {
      return Promise.resolve(this.#checkOut(this.#available.pop().conn));
    }
    if (this.#connections.size < this.#config.maxSize) {
      return Promise.resolve(this.#checkOut(this.#open()));
    }

    const { acquireTimeoutMs } = this.#config;
    return new Promise((resolve, reject) => {
      const startedAt = Date.now();
      this.metrics.queueLength++;

      const waiter = {
        resolve: (conn) => {
          clearTimeout(timer);
          this.metrics.queueLength--;
          this.metrics.totalWaitMs += Date.now() - startedAt;
          resolve(this.#checkOut(conn));
        },
        reject: (err) => {
          clearTimeout(timer);
          this.metrics.queueLength--;
          reject(err);
        },
      };

      const timer = setTimeout(() => {
        const idx = this.#waiters.indexOf(waiter);
        if (idx !== -1) this.#waiters.splice(idx, 1);
        this.metrics.queueLength--;
        this.metrics.timeouts++;
        reject(new Error(`Database connection pool timeout after ${acquireTimeoutMs}ms`));
      }, acquireTimeoutMs);

      this.#waiters.push(waiter);
    });
  }

  /**
   * Return a previously acquired connection to the pool.
   */
  release(conn) {
    const acquiredAt = this.#checkedOut.get(conn);
    if (acquiredAt === undefined) {
      if (!this.#connections.has(conn)) closeQuietly(conn);
      return;
    }
    this.#checkedOut.delete(conn);
    this.metrics.activeConnections--;

    if (acquiredAt !== undefined) {
      const heldMs = Date.now() - acquiredAt;
      if (heldMs > this.#config.maxHoldMs) {
        this.metrics.longHolds++;
        logger.warn("SQLite connection held longer than max hold time", {
          heldMs,
          maxHoldMs: this.#config.maxHoldMs,
        });
      }
    }

    if (!this.#connections.has(conn)) {
      // Closed by reinitialize() while checked out.
      closeQuietly(conn);
    } else if (this.#waiters.length > 0) {
      this.#waiters.shift().resolve(conn);
      return;
    } else {
      this.#available.push({ conn, since: Date.now() });
    }
    this.#trackUsage();
  }

  /**
   * Run `fn(conn)` with an automatically managed connection.
   * Releases the connection even if `fn` throws.
   */
  async run(fn) {
    const conn = await this.acquire();
    try {
      return await fn(conn);
    } finally {
      this.release(conn);
    }
  }

  /**
   * Close connections that have been idle longer than `idleTimeoutMs`,
   * keeping at least `minIdle` open. Returns the number closed.
   */
  reapIdle(now = Date.now()) {
    const { idleTimeoutMs, minIdle } = this.#config;
    let closed = 0;
    // Oldest idle connections sit at the front of the stack.
    while (this.#available.length > minIdle && now - this.#available[0].since >= idleTimeoutMs) {
      const { conn } = this.#available.shift();
      this.#connections.delete(conn);
      closeQuietly(conn);
      closed++;
    }
    if (closed > 0) {
      this.metrics.idleClosed += closed;
      logger.debug(`SQLite pool closed ${closed} idle connection(s)`);
    }
    return closed;
  }

  /**
   * Stop accepting new acquires and close all connections once all in-flight
   * work has returned connections to the pool.
   */
  async drain() {
    this.#draining = true;
    this.#stopReaper();
    logger.info("SQLite pool draining — waiting for active connections");

    return new Promise((resolve) => {
      const check = () => {
        if (this.metrics.activeConnections <= 0) {
          for (const conn of this.#connections) closeQuietly(conn, true);
          this.#connections.clear();
          this.#available = [];
          logger.info("SQLite pool drained and closed");
          resolve();
        } else {
          setTimeout(check, 50);
        }
      };
      check();
    });
  }

  /**
   * Clear the one-way draining flag.
   *
   * Used by tests to keep the draining state from leaking between test
   * cases, and by `reinitialize()` after the automatic-reconnection path
   * has rebuilt the pool (without it, the post-drain health probe would
   * permanently report "Pool is draining" and reconnection could never
   * succeed).
   */
  resetDraining() {
    this.#draining = false;
  }

  /**
   * Rebuild the pool with fresh connections.
   *
   * Used by the automatic-reconnection path (health-monitor's
   * `attemptReconnection`) after a drain: existing connections are closed,
   * the draining flag is cleared, and `minIdle` fresh connections are opened
   * so the pool accepts acquires again.
   */
  reinitialize() {
    for (const conn of this.#connections) closeQuietly(conn);
    this.#connections.clear();
    this.#available = [];
    this.#checkedOut.clear();
    this.metrics.activeConnections = 0;
    this.#aboveWarn = false;
    // Defensive: any waiter still queued (drain normally guarantees none)
    // is rejected rather than left hanging forever.
    for (const waiter of this.#waiters.splice(0)) {
      try {
        waiter.reject(new Error("Connection pool was reinitialised"));
      } catch (_) { /* best-effort */ }
    }
    this.#openIdle(this.#config.minIdle);
    this.#draining = false;
    if (!this.#reaper) this.#startReaper();
  }

  getMetrics() {
    const { maxSize } = this.#config;
    return {
      ...this.metrics,
      poolSize: maxSize,
      minIdle: this.#config.minIdle,
      open: this.#connections.size,
      available: this.#available.length + (maxSize - this.#connections.size),
      idle: this.#available.length,
      usagePercent: this.#usagePercent(this.metrics.activeConnections),
      peakUsagePercent: this.#usagePercent(this.metrics.peakActive),
      draining: this.#draining,
    };
  }
}

export const pool = new SqlitePool();
