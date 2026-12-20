/**
 * Connection pool sizing, idle release, monitoring and load (#1603).
 */
import { jest, describe, test, expect, afterEach } from "@jest/globals";

const mockClose = jest.fn();
let opened = 0;

await jest.unstable_mockModule("better-sqlite3", () => {
  function MockDatabase() {
    opened++;
    this.pragma = jest.fn();
    this.close = mockClose;
  }
  return { default: MockDatabase };
});

const mockWarn = jest.fn();
await jest.unstable_mockModule("../src/logger.js", () => ({
  default: { info: jest.fn(), warn: mockWarn, debug: jest.fn(), error: jest.fn() },
}));

const {
  SqlitePool,
  resolvePoolSize,
  resolvePoolConfig,
  MIN_POOL_SIZE,
  MAX_POOL_SIZE,
} = await import("../src/database/pool.js");

const pools = [];
function makePool(env = {}) {
  const p = new SqlitePool({ ...resolvePoolConfig(env), dbPath: ":memory:" });
  pools.push(p);
  return p;
}

afterEach(async () => {
  while (pools.length) await pools.pop().drain();
  mockWarn.mockClear();
  mockClose.mockClear();
  opened = 0;
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("pool size configuration", () => {
  test("defaults to 10 connections", () => {
    expect(resolvePoolSize({})).toBe(10);
    expect(makePool().getMetrics().poolSize).toBe(10);
  });

  test("SQLITE_POOL_SIZE is honoured within 10–50", () => {
    expect(resolvePoolSize({ SQLITE_POOL_SIZE: "25" })).toBe(25);
  });

  test("SQLITE_POOL_SIZE is clamped to the 10–50 range", () => {
    expect(resolvePoolSize({ SQLITE_POOL_SIZE: "2" })).toBe(MIN_POOL_SIZE);
    expect(resolvePoolSize({ SQLITE_POOL_SIZE: "500" })).toBe(MAX_POOL_SIZE);
    expect(resolvePoolSize({ SQLITE_POOL_SIZE: "abc" })).toBe(10);
  });

  test("pool scales with expected load (Little's law at 80% target)", () => {
    // 1000 rps × 20 ms = 20 concurrent → 25 connections keeps usage at 80%.
    expect(resolvePoolSize({ SQLITE_POOL_EXPECTED_RPS: "1000", SQLITE_POOL_AVG_QUERY_MS: "20" })).toBe(25);
    // Light load still gets the minimum.
    expect(resolvePoolSize({ SQLITE_POOL_EXPECTED_RPS: "100" })).toBe(10);
    // Very heavy load is capped.
    expect(resolvePoolSize({ SQLITE_POOL_EXPECTED_RPS: "10000", SQLITE_POOL_AVG_QUERY_MS: "50" })).toBe(50);
  });

  test("explicit size wins over expected load", () => {
    expect(resolvePoolSize({ SQLITE_POOL_SIZE: "12", SQLITE_POOL_EXPECTED_RPS: "10000" })).toBe(12);
  });

  test("idle timeout defaults to 10 minutes", () => {
    expect(resolvePoolConfig({}).idleTimeoutMs).toBe(600_000);
  });
});

describe("connection lifecycle", () => {
  test("opens minIdle connections eagerly and the rest on demand", async () => {
    const p = makePool({ SQLITE_POOL_MIN_IDLE: "2" });
    expect(p.getMetrics().open).toBe(2);

    const conns = await Promise.all(Array.from({ length: 5 }, () => p.acquire()));
    expect(p.getMetrics().open).toBe(5);
    conns.forEach((c) => p.release(c));
  });

  test("never opens more than the pool size; extra callers queue", async () => {
    const p = makePool();
    const conns = await Promise.all(Array.from({ length: 10 }, () => p.acquire()));
    const queued = p.acquire();
    expect(p.getMetrics().queueLength).toBe(1);
    expect(p.getMetrics().open).toBe(10);

    p.release(conns[0]);
    await expect(queued).resolves.toBe(conns[0]);
    p.release(conns[0]);
    conns.slice(1).forEach((c) => p.release(c));
  });

  test("waiters time out instead of hanging forever", async () => {
    const p = makePool({ SQLITE_CONNECTION_TIMEOUT_MS: "30" });
    const conns = await Promise.all(Array.from({ length: 10 }, () => p.acquire()));

    await expect(p.acquire()).rejects.toThrow("timeout after 30ms");
    expect(p.getMetrics().timeouts).toBe(1);
    expect(p.getMetrics().queueLength).toBe(0);
    conns.forEach((c) => p.release(c));
  });

  test("idle connections are closed after the idle timeout, keeping minIdle", async () => {
    const p = makePool({ SQLITE_POOL_IDLE_TIMEOUT_MS: "600000", SQLITE_POOL_MIN_IDLE: "2" });
    const conns = await Promise.all(Array.from({ length: 8 }, () => p.acquire()));
    conns.forEach((c) => p.release(c));
    expect(p.getMetrics().idle).toBe(8);

    expect(p.reapIdle(Date.now() + 60_000)).toBe(0);
    expect(p.reapIdle(Date.now() + 600_000)).toBe(6);

    const m = p.getMetrics();
    expect(m.open).toBe(2);
    expect(m.idleClosed).toBe(6);
    expect(mockClose).toHaveBeenCalledTimes(6);
  });

  test("background reaper releases idle connections on its own", async () => {
    const p = makePool({ SQLITE_POOL_IDLE_TIMEOUT_MS: "40", SQLITE_POOL_MIN_IDLE: "1" });
    const conns = await Promise.all(Array.from({ length: 4 }, () => p.acquire()));
    conns.forEach((c) => p.release(c));

    await sleep(150);
    expect(p.getMetrics().open).toBe(1);
  });

  test("a closed idle slot is reopened on the next acquire", async () => {
    const p = makePool({ SQLITE_POOL_MIN_IDLE: "0" });
    const c = await p.acquire();
    p.release(c);
    p.reapIdle(Date.now() + 600_000);
    expect(p.getMetrics().open).toBe(0);

    const before = opened;
    const again = await p.acquire();
    expect(opened).toBe(before + 1);
    p.release(again);
  });

  test("connections held past maxHoldMs are reported on release", async () => {
    const p = makePool({ SQLITE_POOL_MAX_HOLD_MS: "10" });
    const c = await p.acquire();
    await sleep(25);
    p.release(c);

    expect(p.getMetrics().longHolds).toBe(1);
    expect(mockWarn).toHaveBeenCalledWith(
      "SQLite connection held longer than max hold time",
      expect.objectContaining({ maxHoldMs: 10 }),
    );
  });
});

describe("pool monitoring", () => {
  test("reports usage percentage and peak usage", async () => {
    const p = makePool({ SQLITE_POOL_SIZE: "20" });
    const conns = await Promise.all(Array.from({ length: 5 }, () => p.acquire()));

    let m = p.getMetrics();
    expect(m.usagePercent).toBe(25);
    expect(m.available).toBe(15);

    conns.forEach((c) => p.release(c));
    m = p.getMetrics();
    expect(m.usagePercent).toBe(0);
    expect(m.peakUsagePercent).toBe(25);
  });

  test("warns once when usage crosses 80%", async () => {
    const p = makePool();
    const conns = await Promise.all(Array.from({ length: 9 }, () => p.acquire()));

    const highUsage = mockWarn.mock.calls.filter(([msg]) => msg === "SQLite pool usage high");
    expect(highUsage).toHaveLength(1);
    expect(highUsage[0][1]).toEqual(expect.objectContaining({ usagePercent: 80, poolSize: 10 }));
    conns.forEach((c) => p.release(c));
  });
});

describe("pool under load", () => {
  test("1000 req/sec keeps usage below 80% with no timeouts", async () => {
    // Fake timers give an exact 1 request/ms arrival rate; real timers on
    // some platforms fire in 15 ms batches and would measure the timer, not
    // the pool.
    jest.useFakeTimers();
    try {
      const p = makePool();
      const requests = 1000;
      const holdMs = 5;
      const work = [];

      for (let t = 0; t < requests; t++) {
        work.push(p.run(() => new Promise((resolve) => setTimeout(() => resolve(t), holdMs))));
        await jest.advanceTimersByTimeAsync(1);
      }
      await jest.advanceTimersByTimeAsync(holdMs);
      const results = await Promise.all(work);

      const m = p.getMetrics();
      expect(results).toHaveLength(requests);
      expect(m.acquires).toBe(requests);
      expect(m.timeouts).toBe(0);
      expect(m.peakUsagePercent).toBeLessThan(80);
      expect(m.activeConnections).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test("a 2x burst beyond capacity queues and completes without exhausting the pool", async () => {
    const p = makePool({ SQLITE_CONNECTION_TIMEOUT_MS: "2000" });
    const results = await Promise.all(
      Array.from({ length: 200 }, (_, i) => p.run(async () => {
        await sleep(2);
        return i;
      })),
    );

    const m = p.getMetrics();
    expect(results).toHaveLength(200);
    expect(m.timeouts).toBe(0);
    expect(m.open).toBeLessThanOrEqual(10);
    expect(m.queueLength).toBe(0);
  });
});
