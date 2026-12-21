import { describe, test, expect } from "@jest/globals";
import request from "supertest";
import express from "express";

import {
  OperationRegistry,
  estimateEtaSeconds,
  CLIENT_TIMEOUT_BUFFER_MS,
} from "../src/operations.js";
import { createOperationsRouter } from "../src/routes/operations.js";
import { errorHandler, notFoundHandler } from "../src/error-response.js";

function fakeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
  };
}

function buildApp(registry, progressIntervalMs = 10) {
  const app = express();
  // Stand-in for attachRole: the caller id comes from a header in tests.
  app.use((req, _res, next) => {
    const id = req.headers["x-test-user"];
    req.user = id ? { id: Number(id) } : null;
    next();
  });
  app.use("/api/v1/operations", createOperationsRouter({ registry, progressIntervalMs }));
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

describe("operation ETA and timeouts (#1633)", () => {
  test("ETA is derived from observed percent", () => {
    const clock = fakeClock();
    const registry = new OperationRegistry({ now: clock.now });
    const { id } = registry.create({ type: "export", expectedDurationMs: 120_000 });
    clock.advance(10_000);
    const snap = registry.update(id, { percent: 25, stage: "rows" });
    // 10 s for 25% means 30 s remaining.
    expect(snap.percent).toBe(25);
    expect(snap.stage).toBe("rows");
    expect(snap.etaSeconds).toBe(30);
  });

  test("ETA falls back to the expected duration before any progress", () => {
    const clock = fakeClock();
    const registry = new OperationRegistry({ now: clock.now });
    const created = registry.create({ type: "calc", expectedDurationMs: 120_000 });
    clock.advance(20_000);
    expect(registry.snapshot(created.id).etaSeconds).toBe(100);
    clock.advance(200_000);
    expect(registry.snapshot(created.id).etaSeconds).toBe(0);
    expect(estimateEtaSeconds({ percent: 0, expectedDurationMs: 1000 }, 5000)).toBe(0);
  });

  test("client timeout is expected duration plus buffer", () => {
    const registry = new OperationRegistry({ now: () => 0 });
    const snap = registry.create({ type: "distribution", expectedDurationMs: 120_000 });
    expect(snap.clientTimeoutMs).toBe(120_000 + CLIENT_TIMEOUT_BUFFER_MS);
  });

  test("percent is clamped and finished operations stop accepting updates", () => {
    const registry = new OperationRegistry({ now: () => 0 });
    const { id } = registry.create({ type: "export", expectedDurationMs: 1000 });
    expect(registry.update(id, { percent: 250 }).percent).toBe(100);
    expect(registry.complete(id, { rows: 3 })).toMatchObject({ status: "completed", percent: 100, etaSeconds: 0 });
    expect(registry.update(id, { percent: 10 })).toBeNull();
    expect(registry.fail(id, new Error("late"))).toBeNull();
  });

  test("failed operations carry the error message", () => {
    const registry = new OperationRegistry({ now: () => 0 });
    const { id } = registry.create({ type: "export", expectedDurationMs: 1000 });
    expect(registry.fail(id, new Error("rpc down"))).toMatchObject({ status: "failed", error: "rpc down" });
  });

  test("create rejects invalid input", () => {
    const registry = new OperationRegistry();
    expect(() => registry.create({ type: "", expectedDurationMs: 1000 })).toThrow(TypeError);
    expect(() => registry.create({ type: "x", expectedDurationMs: 0 })).toThrow(TypeError);
  });
});

describe("GET /api/v1/operations/:id/progress (#1633)", () => {
  test("returns percent, ETA and client timeout for polling clients", async () => {
    const registry = new OperationRegistry();
    const { id } = registry.create({ type: "export", expectedDurationMs: 60_000 });
    registry.update(id, { percent: 40 });

    const res = await request(buildApp(registry)).get(`/api/v1/operations/${id}/progress`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id,
      type: "export",
      status: "running",
      percent: 40,
      clientTimeoutMs: 60_000 + CLIENT_TIMEOUT_BUFFER_MS,
    });
    expect(typeof res.body.etaSeconds).toBe("number");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  test("unknown operation ids return 404", async () => {
    const res = await request(buildApp(new OperationRegistry())).get(
      "/api/v1/operations/00000000-0000-0000-0000-000000000000/progress"
    );
    expect(res.status).toBe(404);
  });

  test("operations owned by another user are reported as not found", async () => {
    const registry = new OperationRegistry();
    const { id } = registry.create({ type: "export", expectedDurationMs: 1000, ownerId: 7 });
    const app = buildApp(registry);

    expect((await request(app).get(`/api/v1/operations/${id}/progress`).set("x-test-user", "8")).status).toBe(404);
    expect((await request(app).get(`/api/v1/operations/${id}/progress`)).status).toBe(404);
    expect((await request(app).get(`/api/v1/operations/${id}/progress`).set("x-test-user", "7")).status).toBe(200);
  });
});

describe("GET /api/v1/operations/:id/stream (#1633)", () => {
  test("sends periodic progress events and a final done event", async () => {
    const registry = new OperationRegistry();
    const { id } = registry.create({ type: "export", expectedDurationMs: 60_000 });
    setTimeout(() => registry.complete(id, { rows: 10 }), 80);

    const res = await request(buildApp(registry, 10))
      .get(`/api/v1/operations/${id}/stream`)
      .buffer(true)
      .parse((response, cb) => {
        let data = "";
        response.on("data", (chunk) => {
          data += chunk;
        });
        response.on("end", () => cb(null, data));
      });

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/event-stream/);
    const progressEvents = (res.body.match(/event: progress/g) ?? []).length;
    expect(progressEvents).toBeGreaterThanOrEqual(2);
    expect(res.body).toContain("event: done");
    expect(res.body).toContain('"status":"completed"');
    expect(res.body).toContain("retry: 10");
  });

  test("a finished operation streams one done event and closes", async () => {
    const registry = new OperationRegistry();
    const { id } = registry.create({ type: "calc", expectedDurationMs: 1000 });
    registry.fail(id, new Error("boom"));

    const res = await request(buildApp(registry))
      .get(`/api/v1/operations/${id}/stream`)
      .buffer(true)
      .parse((response, cb) => {
        let data = "";
        response.on("data", (chunk) => {
          data += chunk;
        });
        response.on("end", () => cb(null, data));
      });

    expect(res.body).toContain("event: done");
    expect(res.body).toContain('"error":"boom"');
    expect(res.body).not.toContain("event: progress");
  });

  test("a stalled operation ends with a timeout event after its client timeout", async () => {
    const registry = new OperationRegistry({ timeoutBufferMs: 0 });
    const { id } = registry.create({ type: "distribution", expectedDurationMs: 30 });

    const res = await request(buildApp(registry, 5))
      .get(`/api/v1/operations/${id}/stream`)
      .buffer(true)
      .parse((response, cb) => {
        let data = "";
        response.on("data", (chunk) => {
          data += chunk;
        });
        response.on("end", () => cb(null, data));
      });

    expect(res.body).toContain("event: timeout");
    expect(res.body).not.toContain("event: done");
  });
});
