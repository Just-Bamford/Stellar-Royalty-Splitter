import { jest, describe, test, expect } from "@jest/globals";
import request from "supertest";

await jest.unstable_mockModule("../src/logger.js", () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const express = (await import("express")).default;
const { getRateLimitConfig } = await import("../src/rate-limit-config.js");
const {
  createEndpointLimiter,
  exportLimiter,
  loginLimiter,
  rateLimitHeaders,
} = await import("../src/middleware/endpoint-rate-limit.js");

function buildApp(limiter, method = "get") {
  const app = express();
  app.set("trust proxy", true);
  app.use(rateLimitHeaders);
  app.use(limiter);
  app[method]("/api/v1/test", (_req, res) => res.json({ ok: true }));
  return app;
}

describe("rate limit configuration", () => {
  test("sensitive endpoints have their own defaults", () => {
    const config = getRateLimitConfig({});
    expect(config.login.max).toBe(5);
    expect(config.mutation.max).toBe(100);
    expect(config.export.max).toBe(2);
    expect(config.admin.env).toContain("RATE_LIMIT_ADMIN_MAX");
  });

  test("each tier is configurable via environment variables", () => {
    const config = getRateLimitConfig({
      RATE_LIMIT_LOGIN_MAX: "3",
      RATE_LIMIT_MUTATION_MAX: "7",
      RATE_LIMIT_EXPORT_MAX: "1",
      RATE_LIMIT_ADMIN_MAX: "50",
    });
    expect(config.login.max).toBe(3);
    expect(config.mutation.max).toBe(7);
    expect(config.export.max).toBe(1);
    expect(config.admin.max).toBe(50);
  });
});

describe("login rate limiter", () => {
  test("allows five attempts per IP, then returns 429 too_many_requests", async () => {
    const app = buildApp(loginLimiter);

    for (let i = 0; i < 5; i++) {
      expect((await request(app).get("/api/v1/test")).status).toBe(200);
    }

    const res = await request(app).get("/api/v1/test");
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ status: 429, code: "too_many_requests" });
    expect(res.headers["retry-after"]).toBe("60");
  });

  test("counts each IP independently", async () => {
    const app = buildApp(loginLimiter);

    for (let i = 0; i < 5; i++) {
      await request(app).get("/api/v1/test").set("X-Forwarded-For", "10.0.0.1");
    }
    expect((await request(app).get("/api/v1/test").set("X-Forwarded-For", "10.0.0.1")).status).toBe(429);
    expect((await request(app).get("/api/v1/test").set("X-Forwarded-For", "10.0.0.2")).status).toBe(200);
  });
});

describe("mutation rate limiter", () => {
  test("limits mutations per user and returns 429 with Retry-After", async () => {
    const app = buildApp(createEndpointLimiter("mutation", { max: 3 }), "post");

    for (let i = 0; i < 3; i++) {
      expect((await request(app).post("/api/v1/test").set("x-api-key", "user-a")).status).toBe(200);
    }

    const blocked = await request(app).post("/api/v1/test").set("x-api-key", "user-a");
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe("too_many_requests");
    expect(blocked.headers["retry-after"]).toBe("60");

    expect((await request(app).post("/api/v1/test").set("x-api-key", "user-b")).status).toBe(200);
  });

  test("does not limit read requests", async () => {
    const app = buildApp(createEndpointLimiter("mutation", { max: 1 }), "get");

    for (let i = 0; i < 3; i++) {
      expect((await request(app).get("/api/v1/test").set("x-api-key", "user-a")).status).toBe(200);
    }
  });
});

describe("export rate limiter", () => {
  test("allows two exports per user per minute, then returns 429", async () => {
    const app = buildApp(exportLimiter);

    for (let i = 0; i < 2; i++) {
      expect((await request(app).get("/api/v1/test").set("x-user-id", "user-a")).status).toBe(200);
    }

    const blocked = await request(app).get("/api/v1/test").set("x-user-id", "user-a");
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe("too_many_requests");
    expect(blocked.headers["retry-after"]).toBe("60");

    expect((await request(app).get("/api/v1/test").set("x-user-id", "user-b")).status).toBe(200);
  });
});

describe("rate limit response headers", () => {
  test("X-RateLimit-Limit and X-RateLimit-Remaining are present on limited responses", async () => {
    const app = buildApp(createEndpointLimiter("export", { max: 1 }));

    const ok = await request(app).get("/api/v1/test").set("x-user-id", "user-a");
    expect(ok.headers["x-ratelimit-limit"]).toBe("1");
    expect(ok.headers["x-ratelimit-remaining"]).toBe("0");

    const blocked = await request(app).get("/api/v1/test").set("x-user-id", "user-a");
    expect(blocked.status).toBe(429);
    expect(blocked.headers["x-ratelimit-limit"]).toBe("1");
    expect(blocked.headers["x-ratelimit-remaining"]).toBe("0");
  });

  test("headers are present on routes without a dedicated limiter", async () => {
    const app = express();
    app.use(rateLimitHeaders);
    app.get("/plain", (_req, res) => res.json({ ok: true }));

    const res = await request(app).get("/plain");
    expect(res.headers["x-ratelimit-limit"]).toBe("100");
    expect(res.headers["x-ratelimit-remaining"]).toBe("100");
  });
});
