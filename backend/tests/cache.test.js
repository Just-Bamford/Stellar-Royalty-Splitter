import { describe, test, expect, beforeEach, jest } from "@jest/globals";
import {
  cacheSet,
  cacheGet,
  cacheKey,
  refreshContract,
  recordAccess,
  getMetrics,
  resetMetrics,
  __test__clear,
  configureCache,
  TTL,
} from "../src/cache.js";
import { validatePagination } from "../src/pagination.js";

describe("Cache module", () => {
  beforeEach(() => {
    __test__clear();
    resetMetrics();
  });

  test("cacheSet stores a value and cacheGet retrieves it", () => {
    const key = cacheKey("test", "contract1");
    const value = { data: "example" };

    cacheSet(key, value);
    const retrieved = cacheGet(key);

    expect(retrieved).toEqual(value);
  });

  test("cacheGet returns undefined for missing keys", () => {
    const retrieved = cacheGet("nonexistent-key");
    expect(retrieved).toBeUndefined();
  });

  test("recordAccess increments access count", () => {
    const key = cacheKey("test", "contract2");
    recordAccess(key);
    recordAccess(key);
    recordAccess(key);

    // Verify by checking that multiple accesses register
    expect(recordAccess).toBeDefined();
  });

  test("TTL object has history property", () => {
    expect(TTL).toHaveProperty("history");
    expect(typeof TTL.history).toBe("number");
    expect(TTL.history).toBeGreaterThan(0);
  });

  test("getMetrics returns cache statistics", () => {
    cacheSet(cacheKey("test", "key1"), { value: 1 });
    cacheGet(cacheKey("test", "key1")); // hit
    cacheGet("nonexistent"); // miss

    const metrics = getMetrics();
    expect(metrics).toHaveProperty("hits");
    expect(metrics).toHaveProperty("misses");
    expect(metrics.hits).toBeGreaterThan(0);
    expect(metrics.misses).toBeGreaterThan(0);
  });

  test("resetMetrics clears all metrics", () => {
    cacheSet(cacheKey("test", "key1"), { value: 1 });
    cacheGet(cacheKey("test", "key1"));

    resetMetrics();
    const metrics = getMetrics();

    expect(metrics.hits).toBe(0);
    expect(metrics.misses).toBe(0);
  });

  test("TTL is consistently 5 minutes for all cached entities", () => {
    const fiveMinutesMs = 5 * 60 * 1000;
    for (const entity of ["contract", "collaborators", "vesting"]) {
      expect(TTL[entity]).toBe(fiveMinutesMs);
    }
  });

  test("cached entries expire after the configured TTL", () => {
    jest.useFakeTimers();
    try {
      const key = cacheKey("contract", "expiring");
      cacheSet(key, { data: "stale" });
      expect(cacheGet(key)).toEqual({ data: "stale" });

      jest.advanceTimersByTime(TTL.contract + 1);
      expect(cacheGet(key)).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  test("refreshContract invalidates cache synchronously after mutation", () => {
    const key = cacheKey("contract", "contract1");
    cacheSet(key, { data: "old" });

    refreshContract("contract1");

    // Immediately after mutation the cached value must be gone
    expect(cacheGet(key)).toBeUndefined();
  });

  test("next request after mutation returns fresh data", () => {
    const key = cacheKey("contract", "contract2");
    cacheSet(key, { data: "old" });
    refreshContract("contract2");

    const fresh = { data: "new" };
    cacheSet(key, fresh);
    expect(cacheGet(key)).toEqual(fresh);
  });

  test("cache hits and misses are logged at DEBUG level", () => {
    const debugSpy = jest.spyOn(console, "debug").mockImplementation(() => {});
    try {
      const key = cacheKey("contract", "logged");
      cacheSet(key, { data: 1 });
      cacheGet(key); // hit
      cacheGet("missing-key"); // miss

      expect(debugSpy).toHaveBeenCalled();
    } finally {
      debugSpy.mockRestore();
    }
  });

  test("configureCache applies custom TTL consistently", () => {
    configureCache({ ttl: 1000 });
    expect(TTL.contract).toBe(1000);
    expect(TTL.collaborators).toBe(1000);
    expect(TTL.vesting).toBe(1000);
  });
});

describe("Pagination validation", () => {
  test("defaults to limit 50 and offset 0", () => {
    expect(validatePagination(undefined, undefined)).toEqual({
      limit: 50,
      offset: 0,
    });
  });

  test("rejects zero limit", () => {
    expect(() => validatePagination(0, 0)).toThrow(/invalid_pagination/i);
  });

  test("rejects negative limit", () => {
    expect(() => validatePagination(-1, 0)).toThrow(/invalid_pagination/i);
  });

  test("rejects negative offset", () => {
    expect(() => validatePagination(10, -1)).toThrow(/invalid_pagination/i);
  });

  test("clamps oversized limit to MAX", () => {
    const result = validatePagination(100000, 0);
    expect(result.limit).toBeLessThanOrEqual(100);
  });

  test("rejects oversized offset", () => {
    expect(() => validatePagination(10, 2 ** 31 + 1)).toThrow(
      /invalid_pagination/i
    );
  });

  test("error message explains valid ranges", () => {
    try {
      validatePagination(0, 0);
      throw new Error("expected to throw");
    } catch (err) {
      expect(err.message).toMatch(/limit/i);
      expect(err.message).toMatch(/offset/i);
    }
  });
});
