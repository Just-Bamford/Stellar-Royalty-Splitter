/**
 * Request logging context (#1599).
 *
 * Uses the real winston logger with a capturing transport, so these tests
 * prove that every log line written while a request is in flight — not just
 * the final "request completed" entry — carries the request ID, and that the
 * caller's identity, duration and payload sizes are recorded.
 */
import { describe, test, expect, beforeAll, afterAll, beforeEach } from "@jest/globals";
import request from "supertest";
import express from "express";
import winston from "winston";
import TransportStream from "winston-transport";

const { default: logger } = await import("../src/logger.js");
const { requestLogger, attachLogIdentity } = await import("../src/middleware/request-logger.js");

const captured = [];

class CaptureTransport extends TransportStream {
  log(info, callback) {
    captured.push(info);
    callback();
  }
}

const capture = new CaptureTransport();
let removedConsole = [];

beforeAll(() => {
  removedConsole = logger.transports.filter((t) => t instanceof winston.transports.Console);
  removedConsole.forEach((t) => logger.remove(t));
  logger.add(capture);
});

afterAll(() => {
  logger.remove(capture);
  removedConsole.forEach((t) => logger.add(t));
});

beforeEach(() => {
  captured.length = 0;
});

function fakeAuth(req, _res, next) {
  const id = req.headers["x-test-user"];
  if (id) req.user = { id: Number(id), walletAddress: `G${"A".repeat(55)}` };
  next();
}

function makeApp() {
  const app = express();
  app.use(requestLogger);
  app.use(fakeAuth);
  app.use(attachLogIdentity);
  app.use(express.json({ limit: "5mb" }));

  app.get("/work", async (_req, res) => {
    logger.info("handler started");
    await new Promise((resolve) => setTimeout(resolve, 15));
    logger.warn("handler finished after await");
    res.json({ ok: true });
  });
  app.post("/echo", (req, res) => res.json(req.body));
  app.get("/big", (_req, res) => res.send("x".repeat(2 * 1024 * 1024)));
  app.get("/boom", () => {
    throw new Error("boom");
  });
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    logger.error("unhandled error", { error: err.message });
    res.status(500).json({ error: err.message });
  });
  return app;
}

const completed = () => captured.filter((e) => e.message === "request completed");

describe("request ID (#1599)", () => {
  test("each request gets a unique UUID echoed in X-Request-Id", async () => {
    const app = makeApp();
    const [a, b] = await Promise.all([request(app).get("/work"), request(app).get("/work")]);

    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    expect(a.headers["x-request-id"]).toMatch(uuid);
    expect(b.headers["x-request-id"]).toMatch(uuid);
    expect(a.headers["x-request-id"]).not.toBe(b.headers["x-request-id"]);
  });

  test("every log line emitted during the request carries its request ID", async () => {
    const res = await request(makeApp()).get("/work");
    const id = res.headers["x-request-id"];

    const messages = captured.filter((e) => e.requestId === id).map((e) => e.message);
    expect(messages).toEqual(
      expect.arrayContaining(["handler started", "handler finished after await", "request completed"]),
    );
  });

  test("concurrent requests never leak IDs into each other's logs", async () => {
    const app = makeApp();
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, i) => request(app).get("/work").set("x-request-id", `req-${i}`)),
    );

    for (const res of responses) {
      const id = res.headers["x-request-id"];
      expect(captured.filter((e) => e.requestId === id)).toHaveLength(3);
    }
  });

  test("error logs from the error handler include the request ID", async () => {
    const res = await request(makeApp()).get("/boom").set("x-request-id", "boom-1");
    expect(res.status).toBe(500);

    const err = captured.find((e) => e.message === "unhandled error");
    expect(err.requestId).toBe("boom-1");
    const done = completed()[0];
    expect(done.level).toBe("error");
    expect(done.status).toBe(500);
  });
});

describe("caller identity (#1599)", () => {
  test("authenticated requests log userId and walletAddress on every line", async () => {
    await request(makeApp()).get("/work").set("x-test-user", "42");

    const lines = captured.filter((e) => e.message !== undefined);
    expect(lines.length).toBeGreaterThanOrEqual(3);
    for (const line of lines) {
      expect(line.userId).toBe(42);
      expect(line.walletAddress).toBe(`G${"A".repeat(55)}`);
    }
  });

  test("anonymous requests omit identity fields", async () => {
    await request(makeApp()).get("/work");
    for (const line of captured) {
      expect(line.userId).toBeUndefined();
      expect(line.walletAddress).toBeUndefined();
    }
  });
});

describe("timing and sizes (#1599)", () => {
  test("duration is logged in milliseconds", async () => {
    await request(makeApp()).get("/work");
    const { duration } = completed()[0];
    expect(typeof duration).toBe("number");
    expect(duration).toBeGreaterThanOrEqual(10);
  });

  test("request and response sizes are logged in bytes", async () => {
    const body = { payload: "y".repeat(1000) };
    const res = await request(makeApp()).post("/echo").send(body);

    const entry = completed()[0];
    expect(entry.requestBytes).toBe(Buffer.byteLength(JSON.stringify(body)));
    expect(entry.responseBytes).toBe(Buffer.byteLength(res.text));
    expect(entry.largePayload).toBeUndefined();
  });

  test("large responses are flagged", async () => {
    await request(makeApp()).get("/big");
    const entry = completed()[0];
    expect(entry.responseBytes).toBe(2 * 1024 * 1024);
    expect(entry.largePayload).toBe(true);
  });

  test("requests without a body log zero request bytes", async () => {
    await request(makeApp()).get("/work");
    expect(completed()[0].requestBytes).toBe(0);
  });
});

describe("log context outside a request", () => {
  test("logs written outside a request carry no request ID", () => {
    logger.info("background job tick");
    const entry = captured.find((e) => e.message === "background job tick");
    expect(entry.requestId).toBeUndefined();
  });
});
