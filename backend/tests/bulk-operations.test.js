import { jest, describe, test, expect } from "@jest/globals";
import {
  createOperationRegistry,
  processInBatches,
  splitIntoBatches,
  computeProgress,
  MAX_BATCH_SIZE,
} from "../src/services/bulk-operations.js";

function clock(start = 1000) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

describe("bulk operations batching (#1635)", () => {
  test("splits items into batches smaller than 1000", () => {
    const items = Array.from({ length: 2500 }, (_, i) => i);
    const batches = splitIntoBatches(items, 999);
    expect(batches.map((b) => b.length)).toEqual([999, 999, 502]);
    expect(batches.flat()).toEqual(items);
  });

  test("rejects batch sizes of 1000 or more", () => {
    expect(() => splitIntoBatches([1], 1000)).toThrow(RangeError);
    expect(() => splitIntoBatches([1], 0)).toThrow(RangeError);
    expect(MAX_BATCH_SIZE).toBe(999);
  });

  test("processInBatches calls the handler once per batch and reaches 100%", async () => {
    const c = clock();
    const registry = createOperationRegistry({ now: c.now });
    const operation = registry.create({ type: "test", total: 2500 });
    const handler = jest.fn(async (batch) => {
      c.advance(100);
      return batch.length;
    });

    const result = await processInBatches({
      registry,
      operation,
      items: Array.from({ length: 2500 }, (_, i) => i),
      batchSize: 999,
      handler,
    });

    expect(handler.mock.calls.map(([batch]) => batch.length)).toEqual([999, 999, 502]);
    expect(result).toMatchObject({ status: "completed", processed: 2500, percent: 100, etaMs: 0 });
  });
});

describe("bulk operations progress (#1635)", () => {
  test("percent and ETA come from items done and elapsed time", () => {
    expect(computeProgress({ processed: 250, total: 1000, startedAt: 0, now: 5000 })).toEqual({
      percent: 25,
      etaMs: 15000,
    });
    expect(computeProgress({ processed: 0, total: 1000, startedAt: 0, now: 0 })).toEqual({
      percent: 0,
      etaMs: null,
    });
  });

  test("progress is visible through the registry while a batch runs", async () => {
    const c = clock();
    const registry = createOperationRegistry({ now: c.now });
    const operation = registry.create({ type: "test", total: 2000 });
    const seen = [];
    await processInBatches({
      registry,
      operation,
      items: Array.from({ length: 2000 }, (_, i) => i),
      batchSize: 500,
      handler: async () => {
        c.advance(1000);
        seen.push(registry.get(operation.id).percent);
      },
    });
    expect(seen).toEqual([0, 25, 50, 75]);
  });
});

describe("bulk operations cancel (#1635)", () => {
  test("DELETE-style cancel stops the run before the next batch", async () => {
    const registry = createOperationRegistry();
    const operation = registry.create({ type: "test", total: 3000 });
    const handler = jest.fn(async () => {
      if (handler.mock.calls.length === 1) registry.cancel(operation.id);
    });

    const result = await processInBatches({
      registry,
      operation,
      items: Array.from({ length: 3000 }, (_, i) => i),
      batchSize: 999,
      handler,
    });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("cancelled");
    expect(result.processed).toBe(999);
  });

  test("cancel of an unknown or finished operation is reported", async () => {
    const registry = createOperationRegistry();
    expect(registry.cancel("missing")).toEqual({ found: false });
    const operation = registry.create({ type: "test", total: 1 });
    await processInBatches({ registry, operation, items: [1], handler: () => {} });
    expect(registry.cancel(operation.id)).toEqual({ found: true, cancelled: false, status: "completed" });
  });

  test("a run past its timeout is stopped and marked timed_out", async () => {
    jest.useFakeTimers();
    try {
      const registry = createOperationRegistry();
      const operation = registry.create({ type: "test", total: 2 });
      const handler = jest.fn(
        () => new Promise((resolve) => setTimeout(resolve, 5000))
      );
      const run = processInBatches({
        registry,
        operation,
        items: [1, 2],
        batchSize: 1,
        timeoutMs: 1000,
        handler,
      });
      await jest.advanceTimersByTimeAsync(1000);
      await jest.advanceTimersByTimeAsync(5000);
      const result = await run;
      expect(result.status).toBe("timed_out");
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("bulk operations resource release (#1635)", () => {
  function fakeFile() {
    return { closed: false, buffer: Buffer.alloc(1024), close() { this.closed = true; this.buffer = null; } };
  }

  test("releases the file and buffers on success", async () => {
    const registry = createOperationRegistry();
    const operation = registry.create({ type: "test", total: 2 });
    const file = fakeFile();
    await processInBatches({
      registry,
      operation,
      items: [1, 2],
      batchSize: 1,
      handler: () => {},
      release: () => file.close(),
    });
    expect(file.closed).toBe(true);
    expect(file.buffer).toBeNull();
  });

  test("releases the file and buffers when the handler fails, and reports the failure", async () => {
    const registry = createOperationRegistry();
    const operation = registry.create({ type: "test", total: 2 });
    const file = fakeFile();
    await expect(
      processInBatches({
        registry,
        operation,
        items: [1, 2],
        batchSize: 1,
        handler: async () => {
          throw new Error("db locked");
        },
        release: () => file.close(),
      })
    ).rejects.toThrow("db locked");
    expect(file.closed).toBe(true);
    expect(registry.get(operation.id).status).toBe("failed");
  });

  test("releases the file and buffers when the run is cancelled", async () => {
    const registry = createOperationRegistry();
    const operation = registry.create({ type: "test", total: 4 });
    const file = fakeFile();
    await processInBatches({
      registry,
      operation,
      items: [1, 2, 3, 4],
      batchSize: 2,
      handler: () => registry.cancel(operation.id),
      release: () => file.close(),
    });
    expect(file.closed).toBe(true);
    expect(registry.get(operation.id).status).toBe("cancelled");
  });

  test("a throwing release callback does not hide the operation outcome", async () => {
    const registry = createOperationRegistry();
    const operation = registry.create({ type: "test", total: 1 });
    const result = await processInBatches({
      registry,
      operation,
      items: [1],
      handler: () => {},
      release: () => {
        throw new Error("unlink failed");
      },
    });
    expect(result.status).toBe("completed");
  });
});
