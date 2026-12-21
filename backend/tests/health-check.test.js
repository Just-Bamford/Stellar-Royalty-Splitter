import { jest, describe, test, expect, beforeEach, afterEach } from "@jest/globals";
import request from "supertest";

// Health check endpoint (#1671): GET /health must verify critical
// dependencies (database, cache, Horizon), return 200 when healthy and
// 503 when any critical dependency is down, include per-dependency
// status, complete within 5 seconds, and need no authentication.

const checkHorizonConnectivity = jest.fn();
const getNetworkLabel = jest.fn(() => "Testnet");
const getMigrationVersion = jest.fn(() => 14);
const checkCacheHealth = jest.fn();

await jest.unstable_mockModule("../src/stellar.js", () => ({
  checkHorizonConnectivity,
  getNetworkLabel,
  server: {},
  networkPassphrase: "Test SDF Network ; September 2015",
}));

await jest.unstable_mockModule("../src/database/index.js", () => ({
  getMigrationVersion,
}));

await jest.unstable_mockModule("../src/cache.js", () => ({
  checkCacheHealth,
}));

const express = (await import("express")).default;
const { livenessRouter } = await import("../src/routes/liveness.js");

// No auth or rate-limit middleware in front of the router — mirroring
// src/index.js, where /health is exempt from the general rate limiter
// and no authentication is applied to it.
const app = express();
app.use(livenessRouter);

function mockAllHealthy() {
  getMigrationVersion.mockReturnValue(14);
  checkCacheHealth.mockResolvedValue({
    connected: true,
    configured: false,
    mode: "in-memory",
  });
  checkHorizonConnectivity.mockResolvedValue({
    connected: true,
    url: "https://horizon-testnet.stellar.org",
  });
}

describe("GET /health (#1671)", () => {
  beforeEach(() => {
    mockAllHealthy();
  });

  afterEach(() => {
    jest.clearAllMocks();
    delete process.env.HEALTH_CHECK_TIMEOUT_MS;
  });

  test("returns 200 healthy with per-dependency status when all dependencies are up", async () => {
    const res = await request(app).get("/health");

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("healthy");
    expect(res.body.ok).toBe(true);
    expect(res.body.dependencies).toEqual({
      database: "ok",
      cache: "ok",
      horizon: "ok",
    });
    expect(res.body.network).toBe("Testnet");
    expect(typeof res.body.uptime).toBe("number");
    expect(typeof res.body.responseTimeMs).toBe("number");
    expect(new Date(res.body.timestamp).toISOString()).toBe(res.body.timestamp);
    // Every critical dependency is actually verified, not assumed.
    expect(getMigrationVersion).toHaveBeenCalled();
    expect(checkCacheHealth).toHaveBeenCalled();
    expect(checkHorizonConnectivity).toHaveBeenCalled();
  });

  test("returns 503 when the database is down", async () => {
    getMigrationVersion.mockImplementation(() => {
      throw new Error("database is locked");
    });

    const res = await request(app).get("/health");

    expect(res.status).toBe(503);
    expect(res.body.status).toBe("unhealthy");
    expect(res.body.ok).toBe(false);
    expect(res.body.dependencies).toEqual({
      database: "down",
      cache: "ok",
      horizon: "ok",
    });
  });

  test("returns 503 when the cache is down", async () => {
    checkCacheHealth.mockResolvedValue({
      connected: false,
      configured: true,
      mode: "redis",
    });

    const res = await request(app).get("/health");

    expect(res.status).toBe(503);
    expect(res.body.status).toBe("unhealthy");
    expect(res.body.dependencies.cache).toBe("down");
    expect(res.body.dependencies.database).toBe("ok");
    expect(res.body.dependencies.horizon).toBe("ok");
  });

  test("returns 503 when the cache check throws", async () => {
    checkCacheHealth.mockRejectedValue(new Error("redis unavailable"));

    const res = await request(app).get("/health");

    expect(res.status).toBe(503);
    expect(res.body.dependencies.cache).toBe("down");
  });

  test("returns 503 when Horizon (critical external service) is down", async () => {
    checkHorizonConnectivity.mockResolvedValue({
      connected: false,
      url: "https://horizon-testnet.stellar.org",
    });

    const res = await request(app).get("/health");

    expect(res.status).toBe(503);
    expect(res.body.status).toBe("unhealthy");
    expect(res.body.dependencies.horizon).toBe("down");
    expect(res.body.dependencies.database).toBe("ok");
    expect(res.body.dependencies.cache).toBe("ok");
  });

  test("returns 503 when the Horizon check throws", async () => {
    checkHorizonConnectivity.mockRejectedValue(new Error("network error"));

    const res = await request(app).get("/health");

    expect(res.status).toBe(503);
    expect(res.body.dependencies.horizon).toBe("down");
  });

  test("completes within 5 seconds even when a dependency hangs", async () => {
    checkHorizonConnectivity.mockImplementation(() => new Promise(() => {}));
    process.env.HEALTH_CHECK_TIMEOUT_MS = "50";

    const startedAt = Date.now();
    const res = await request(app).get("/health");
    const elapsedMs = Date.now() - startedAt;

    expect(res.status).toBe(503);
    expect(res.body.dependencies.horizon).toBe("down");
    expect(res.body.dependencies.database).toBe("ok");
    expect(elapsedMs).toBeLessThan(5_000);
  });

  test("requires no authentication", async () => {
    // No x-api-key / Authorization header is sent.
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
  });

  test("never includes secrets, API keys, env vars, or dependency URLs", async () => {
    const res = await request(app).get("/health");

    const payload = JSON.stringify(res.body).toLowerCase();
    expect(payload).not.toMatch(/key|secret|token|password|redis:\/\//);
    expect(payload).not.toContain("horizon-testnet.stellar.org");
  });
});
