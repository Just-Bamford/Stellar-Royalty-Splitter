import { jest, describe, test, expect } from "@jest/globals";
import {
  runWithRetry,
  retryStoredFailure,
  isTransientError,
  retryDelayMs,
  getRetryConfig,
} from "../src/services/transaction-retry.js";

const config = { maxRetries: 3, baseDelayMs: 1000, maxDelayMs: 16000 };

function transient(message = "socket hang up") {
  const err = new Error(message);
  err.code = "ECONNRESET";
  return err;
}

function httpError(status, message = "failed") {
  const err = new Error(message);
  err.status = status;
  return err;
}

function makeDeps(overrides = {}) {
  const storeCalls = [];
  const updateCalls = [];
  let nextId = 1;
  return {
    sleep: jest.fn(async () => {}),
    audit: jest.fn(),
    notify: jest.fn(),
    store: jest.fn((record) => {
      storeCalls.push(record);
      return nextId++;
    }),
    update: jest.fn((id, changes) => updateCalls.push({ id, changes })),
    storeCalls,
    updateCalls,
    ...overrides,
  };
}

describe("transient error classification (#1636)", () => {
  test("network errors, timeouts, 408/429/5xx are transient", () => {
    expect(isTransientError(transient())).toBe(true);
    expect(isTransientError(Object.assign(new Error("t"), { code: "ETIMEDOUT" }))).toBe(true);
    expect(isTransientError(Object.assign(new Error("t"), { name: "TimeoutError" }))).toBe(true);
    for (const status of [408, 429, 500, 502, 503, 504]) {
      expect(isTransientError(httpError(status))).toBe(true);
    }
  });

  test("validation and other 4xx errors are not transient", () => {
    for (const status of [400, 401, 403, 404, 422]) {
      expect(isTransientError(httpError(status))).toBe(false);
    }
    expect(isTransientError(new Error("invalid XDR"))).toBe(false);
  });
});

describe("backoff schedule (#1636)", () => {
  test("delays are 1s, 2s, 4s and capped at maxDelayMs", () => {
    expect([1, 2, 3].map((n) => retryDelayMs(n, config))).toEqual([1000, 2000, 4000]);
    expect(retryDelayMs(6, { ...config, maxDelayMs: 16000 })).toBe(16000);
  });

  test("TX_MAX_RETRIES and TX_RETRY_BASE_DELAY_MS are configurable", () => {
    const cfg = getRetryConfig({ TX_MAX_RETRIES: "5", TX_RETRY_BASE_DELAY_MS: "250" });
    expect(cfg.maxRetries).toBe(5);
    expect(cfg.baseDelayMs).toBe(250);
    expect(getRetryConfig({ TX_MAX_RETRIES: "nope" }).maxRetries).toBe(3);
  });
});

describe("runWithRetry (#1636)", () => {
  test("retries transient failures with 1s, 2s, 4s delays and then succeeds", async () => {
    const deps = makeDeps();
    const operation = jest
      .fn()
      .mockRejectedValueOnce(transient())
      .mockRejectedValueOnce(httpError(503))
      .mockResolvedValueOnce("xdr-ok");

    const outcome = await runWithRetry({ operation, operationType: "buildBatch", config, deps });

    expect(outcome).toEqual({ ok: true, value: "xdr-ok", attempts: 3 });
    expect(operation).toHaveBeenCalledTimes(3);
    expect(deps.sleep.mock.calls.map((c) => c[0])).toEqual([1000, 2000]);
    expect(deps.store).not.toHaveBeenCalled();
    expect(deps.notify).toHaveBeenCalledWith(expect.objectContaining({ title: "Transaction recovered" }));
  });

  test("exhausts after maxRetries (4 attempts total), stores the failure and notifies", async () => {
    const deps = makeDeps();
    const operation = jest.fn(async () => {
      throw transient("still down");
    });

    const outcome = await runWithRetry({
      operation,
      operationType: "buildBatch",
      context: { walletAddress: "GABC", contractId: "CABC", payload: { n: 1 } },
      config,
      deps,
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.attempts).toBe(4);
    expect(outcome.failedTransactionId).toBe(1);
    expect(operation).toHaveBeenCalledTimes(4);
    expect(deps.sleep.mock.calls.map((c) => c[0])).toEqual([1000, 2000, 4000]);
    expect(deps.storeCalls[0]).toMatchObject({
      operationType: "buildBatch",
      walletAddress: "GABC",
      attempts: 4,
      payload: { n: 1 },
    });
    expect(deps.notify).toHaveBeenCalledWith(
      expect.objectContaining({ walletAddress: "GABC", title: "Transaction failed" })
    );
  });

  test("does not retry validation or other 4xx errors", async () => {
    const deps = makeDeps();
    const operation = jest.fn(async () => {
      throw httpError(400, "bad request");
    });

    const outcome = await runWithRetry({ operation, operationType: "buildBatch", config, deps });

    expect(operation).toHaveBeenCalledTimes(1);
    expect(deps.sleep).not.toHaveBeenCalled();
    expect(outcome.ok).toBe(false);
    expect(outcome.attempts).toBe(1);
  });

  test("every attempt is written to the audit trail", async () => {
    const deps = makeDeps();
    const operation = jest
      .fn()
      .mockRejectedValueOnce(transient())
      .mockRejectedValueOnce(httpError(500))
      .mockRejectedValueOnce(httpError(400))
      .mockResolvedValueOnce("never reached");

    await runWithRetry({ operation, operationType: "buildBatch", config, deps });

    const outcomes = deps.audit.mock.calls.map(([event]) => event.payload.outcome);
    expect(outcomes).toEqual(["retry_scheduled", "retry_scheduled", "failed"]);
    expect(deps.audit.mock.calls.map(([event]) => event.payload.attempt)).toEqual([1, 2, 3]);
  });

  test("a stored failure can be retried manually and is marked succeeded", async () => {
    const record = {
      id: 7,
      operationType: "buildBatch",
      walletAddress: "GABC",
      contractId: null,
      payload: { operations: [] },
      status: "failed",
    };
    const deps = makeDeps({ get: jest.fn(() => record) });
    const executor = jest.fn().mockResolvedValueOnce("built");

    const result = await retryStoredFailure(7, {
      executors: { buildBatch: executor },
      config,
      deps,
    });

    expect(executor).toHaveBeenCalledWith({ operations: [] });
    expect(result).toMatchObject({ found: true, retried: true, ok: true, failedTransactionId: 7 });
    expect(deps.store).not.toHaveBeenCalled();
    expect(deps.updateCalls.map((c) => c.changes.status)).toEqual(["retried", "succeeded"]);
  });

  test("a manual retry that fails again stays stored as failed", async () => {
    const record = { id: 9, operationType: "buildBatch", walletAddress: "GABC", payload: {}, status: "failed" };
    const deps = makeDeps({ get: jest.fn(() => record) });
    const executor = jest.fn(async () => {
      throw httpError(400, "bad input");
    });

    const result = await retryStoredFailure(9, { executors: { buildBatch: executor }, config, deps });

    expect(result).toMatchObject({ found: true, retried: true, ok: false, attempts: 1, failedTransactionId: 9 });
    expect(deps.updateCalls.at(-1).changes.status).toBe("failed");
    expect(deps.updateCalls.at(-1).id).toBe(9);
  });

  test("a record that is not failed is not retried again", async () => {
    const deps = makeDeps({ get: () => ({ id: 3, operationType: "buildBatch", payload: {}, status: "succeeded" }) });
    const executor = jest.fn();
    const result = await retryStoredFailure(3, { executors: { buildBatch: executor }, config, deps });
    expect(result).toEqual({ found: true, status: "succeeded", retried: false });
    expect(executor).not.toHaveBeenCalled();
  });
});
