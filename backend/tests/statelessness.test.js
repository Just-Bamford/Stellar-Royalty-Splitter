// Statelessness checks for request handling (#1640).
//
// Each request must get a response built only from its own input. These tests
// send concurrent requests with different inputs and check that every response
// matches its own request, and that the same input always gives the same
// response. Handlers wait a random delay so requests overlap in time.

import { jest, describe, test, expect, beforeEach } from "@jest/globals";
import request from "supertest";
import express from "express";
import {
  idempotencyMiddleware,
  createIdempotencyMiddleware,
  deduplicationMiddleware,
  clearInFlightRequests,
} from "../src/idempotency.js";

const randomDelay = () => new Promise((resolve) => setTimeout(resolve, Math.random() * 8));

// Builds a small app for each test so route handlers and mock counters are fresh.
function buildApp() {
  const app = express();
  app.use(express.json());

  const echoHandler = jest.fn(async (req, res) => {
    await randomDelay();
    // Derive the response only from this request's body, never from shared state.
    res.json({ input: req.body, digest: `${req.body.id}:${req.body.amount}` });
  });

  app.post("/echo", (req, res) => echoHandler(req, res));

  const opA = jest.fn(async (req, res) => {
    await randomDelay();
    res.status(201).json({ operation: "a", value: req.body.value });
  });
  const opB = jest.fn(async (req, res) => {
    await randomDelay();
    res.status(201).json({ operation: "b", value: req.body.value });
  });

  app.post("/op-a", createIdempotencyMiddleware("op-a"), opA);
  app.post("/op-b", createIdempotencyMiddleware("op-b"), opB);

  app.post("/dedup-a", deduplicationMiddleware("dedup-a"), idempotencyMiddleware, opA);
  app.post("/dedup-b", deduplicationMiddleware("dedup-b"), idempotencyMiddleware, opB);

  return { app, echoHandler, opA, opB };
}

// Idempotency keys are process-wide, so each test uses its own prefix.
let keyPrefix;
const uniqueKey = (suffix) => `${keyPrefix}-${suffix}`;

beforeEach(() => {
  clearInFlightRequests();
  keyPrefix = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
});

describe("concurrent requests are independent", () => {
  test("each concurrent request receives a response for its own input", async () => {
    const { app, echoHandler } = buildApp();
    const inputs = Array.from({ length: 25 }, (_, i) => ({ id: `req-${i}`, amount: i * 3 }));

    const responses = await Promise.all(
      inputs.map((body) => request(app).post("/echo").send(body)),
    );

    responses.forEach((res, i) => {
      expect(res.status).toBe(200);
      expect(res.body.input).toEqual(inputs[i]);
      expect(res.body.digest).toBe(`req-${i}:${i * 3}`);
    });
    expect(echoHandler).toHaveBeenCalledTimes(inputs.length);
  });

  test("the same input gives the same response every time, including concurrently", async () => {
    const { app } = buildApp();
    const body = { id: "stable", amount: 42 };

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => request(app).post("/echo").send(body)),
    );
    const sequential = await request(app).post("/echo").send(body);

    const serialised = responses.map((res) => JSON.stringify(res.body));
    expect(new Set(serialised).size).toBe(1);
    expect(JSON.stringify(sequential.body)).toBe(serialised[0]);
  });

  test("a request does not leak data into a later request on the same app", async () => {
    const { app } = buildApp();

    const first = await request(app).post("/echo").send({ id: "first", amount: 1, secret: "x" });
    const second = await request(app).post("/echo").send({ id: "second", amount: 2 });

    expect(first.body.input).toEqual({ id: "first", amount: 1, secret: "x" });
    expect(second.body.input).toEqual({ id: "second", amount: 2 });
    expect(second.body.input).not.toHaveProperty("secret");
  });
});

describe("idempotency responses are scoped to the operation", () => {
  test("the same Idempotency-Key on a different operation runs that operation", async () => {
    const { app, opA, opB } = buildApp();
    const key = uniqueKey("shared");

    const a = await request(app).post("/op-a").set("Idempotency-Key", key).send({ value: 1 });
    const b = await request(app).post("/op-b").set("Idempotency-Key", key).send({ value: 2 });

    expect(a.body).toEqual({ operation: "a", value: 1 });
    // Must not replay operation A's cached response.
    expect(b.body).toEqual({ operation: "b", value: 2 });
    expect(opA).toHaveBeenCalledTimes(1);
    expect(opB).toHaveBeenCalledTimes(1);
  });

  test("a retry of the same operation and key returns the cached response", async () => {
    const { app, opA } = buildApp();
    const key = uniqueKey("retry");

    const first = await request(app).post("/op-a").set("Idempotency-Key", key).send({ value: 7 });
    const retry = await request(app).post("/op-a").set("Idempotency-Key", key).send({ value: 7 });

    expect(retry.status).toBe(first.status);
    expect(retry.body).toEqual(first.body);
    expect(opA).toHaveBeenCalledTimes(1);
  });

  test("concurrent different keys on the same operation each get their own response", async () => {
    const { app, opA } = buildApp();

    const responses = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        request(app)
          .post("/op-a")
          .set("Idempotency-Key", uniqueKey(`k-${i}`))
          .send({ value: i }),
      ),
    );

    responses.forEach((res, i) => {
      expect(res.body).toEqual({ operation: "a", value: i });
    });
    expect(opA).toHaveBeenCalledTimes(12);
  });

  test("deduplication operations stay separate for the same key", async () => {
    const { app, opA, opB } = buildApp();
    const key = uniqueKey("dedup");

    const [a, b] = await Promise.all([
      request(app).post("/dedup-a").set("Idempotency-Key", key).send({ value: 10 }),
      request(app).post("/dedup-b").set("Idempotency-Key", key).send({ value: 20 }),
    ]);

    expect(a.body).toEqual({ operation: "a", value: 10 });
    expect(b.body).toEqual({ operation: "b", value: 20 });
    expect(opA).toHaveBeenCalledTimes(1);
    expect(opB).toHaveBeenCalledTimes(1);
  });
});
