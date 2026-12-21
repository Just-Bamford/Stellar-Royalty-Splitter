/**
 * Batched bulk operations with progress, cancellation, a timeout and guaranteed
 * resource release.
 *
 *   - Items are processed in batches of at most MAX_BATCH_SIZE (999) items.
 *   - Progress (percent complete and ETA) is kept in an in-memory registry and
 *     read through GET /admin/bulk-operations/:id.
 *   - DELETE /admin/bulk-operations/:id cancels the run. Cancellation takes
 *     effect before the next batch starts.
 *   - A run that exceeds timeoutMs (default 60s) is stopped the same way.
 *   - The `release` callback runs once on success, failure, cancel and timeout.
 *     Use it to close handles and drop buffers that belong to the run.
 */

import { randomUUID } from "node:crypto";

export const DEFAULT_BATCH_SIZE = 500;
export const MAX_BATCH_SIZE = 999;
export const DEFAULT_TIMEOUT_MS = 60000;

export const OPERATION_STATUSES = ["pending", "running", "completed", "failed", "cancelled", "timed_out"];

function assertBatchSize(batchSize) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH_SIZE) {
    throw new RangeError(`batchSize must be an integer between 1 and ${MAX_BATCH_SIZE}`);
  }
}

export function splitIntoBatches(items, batchSize = DEFAULT_BATCH_SIZE) {
  assertBatchSize(batchSize);
  const batches = [];
  for (let i = 0; i < items.length; i += batchSize) {
    batches.push(items.slice(i, i + batchSize));
  }
  return batches;
}

/** Percent complete and remaining-time estimate from the work done so far. */
export function computeProgress({ processed, total, startedAt, now }) {
  const percent = total === 0 ? 100 : Math.min(100, Math.floor((processed / total) * 100));
  const elapsedMs = Math.max(0, now - startedAt);
  let etaMs = null;
  if (processed > 0 && processed < total) {
    etaMs = Math.round((elapsedMs / processed) * (total - processed));
  } else if (processed >= total) {
    etaMs = 0;
  }
  return { percent, etaMs };
}

/**
 * In-memory registry of bulk operations. Finished operations are kept until
 * `maxEntries` is exceeded, oldest first.
 */
export function createOperationRegistry({ now = () => Date.now(), maxEntries = 200 } = {}) {
  const entries = new Map();

  function publicView(entry) {
    return Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "controller"));
  }

  function prune() {
    if (entries.size <= maxEntries) return;
    for (const [id, entry] of entries) {
      if (entries.size <= maxEntries) break;
      if (entry.status !== "running" && entry.status !== "pending") entries.delete(id);
    }
  }

  return {
    create({ type, total }) {
      const entry = {
        id: randomUUID(),
        type,
        status: "pending",
        total,
        processed: 0,
        percent: 0,
        etaMs: null,
        startedAt: null,
        finishedAt: null,
        error: null,
        controller: new AbortController(),
      };
      entries.set(entry.id, entry);
      prune();
      return publicView(entry);
    },
    get(id) {
      const entry = entries.get(id);
      return entry ? publicView(entry) : null;
    },
    list() {
      return [...entries.values()].map(publicView);
    },
    /** Internal: used by processInBatches to update progress. */
    _internal(id) {
      return entries.get(id) ?? null;
    },
    cancel(id) {
      const entry = entries.get(id);
      if (!entry) return { found: false };
      if (entry.status !== "running" && entry.status !== "pending") {
        return { found: true, cancelled: false, status: entry.status };
      }
      entry.controller.abort(new Error("cancelled"));
      return { found: true, cancelled: true, status: entry.status };
    },
    now,
  };
}

/**
 * Process `items` in batches of `batchSize`, calling `handler(batch, info)` for
 * each batch. Returns the final operation view.
 *
 * @param {object} args
 * @param {ReturnType<typeof createOperationRegistry>} args.registry
 * @param {{id: string}} args.operation   Operation created in the registry.
 * @param {Array} args.items
 * @param {(batch: Array, info: {batchIndex: number, signal: AbortSignal}) => Promise<void>|void} args.handler
 * @param {() => void} [args.release]     Called exactly once in finally.
 * @param {number} [args.batchSize]
 * @param {number} [args.timeoutMs]
 */
export async function processInBatches({
  registry,
  operation,
  items,
  handler,
  release = () => {},
  batchSize = DEFAULT_BATCH_SIZE,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  assertBatchSize(batchSize);
  const entry = registry._internal(operation.id);
  if (!entry) throw new Error("Unknown bulk operation");

  const { signal } = entry.controller;
  const batches = splitIntoBatches(items, batchSize);
  const total = items.length;
  let timer = null;
  let thrown = null;

  entry.status = "running";
  entry.startedAt = registry.now();
  entry.total = total;

  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      entry.controller.abort(new Error("timeout"));
    }, timeoutMs);
    timer.unref?.();
  }

  try {
    for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
      if (signal.aborted) break;
      await handler(batches[batchIndex], { batchIndex, signal });
      entry.processed += batches[batchIndex].length;
      Object.assign(entry, computeProgress({ processed: entry.processed, total, startedAt: entry.startedAt, now: registry.now() }));
    }
    if (!signal.aborted) {
      entry.status = "completed";
      Object.assign(entry, computeProgress({ processed: entry.processed, total, startedAt: entry.startedAt, now: registry.now() }));
    }
  } catch (error) {
    thrown = error;
    entry.status = "failed";
    entry.error = error?.message ?? String(error);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal.aborted && entry.status === "running") {
      const reason = signal.reason?.message;
      entry.status = reason === "timeout" ? "timed_out" : "cancelled";
      entry.error = reason ?? null;
    }
    entry.finishedAt = registry.now();
    try {
      release();
    } catch {
      // A failing release must not hide the operation's own outcome.
    }
  }

  if (thrown) throw thrown;
  return registry.get(operation.id);
}
