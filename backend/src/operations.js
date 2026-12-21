/**
 * Long-running operation registry (#1633).
 *
 * Operations (exports, calculations, distributions) can run for a minute or
 * more. Each one is registered here with its expected duration; the worker
 * reports percent complete and the registry derives an ETA. Clients read
 * progress either by polling `GET /api/v1/operations/:id/progress` or by
 * subscribing to `GET /api/v1/operations/:id/stream` (Server-Sent Events).
 *
 * The client timeout for an operation is its expected duration plus a buffer
 * (30 s by default), so a slow-but-healthy operation is never cut off by a
 * client that gave up early.
 *
 * State is in-memory and per process, which matches how the rest of the
 * backend keeps transient job state. Finished operations are pruned after an
 * hour, and the registry is capped to bound memory.
 */

import { randomUUID } from "crypto";

export const PROGRESS_INTERVAL_MS = 5000;
export const CLIENT_TIMEOUT_BUFFER_MS = 30_000;
const FINISHED_RETENTION_MS = 60 * 60 * 1000;
const MAX_OPERATIONS = 1000;

export class OperationRegistry {
  /**
   * @param {object} [options]
   * @param {() => number} [options.now]               clock, injectable for tests
   * @param {number} [options.timeoutBufferMs]         buffer added to the expected duration
   */
  constructor({ now = () => Date.now(), timeoutBufferMs = CLIENT_TIMEOUT_BUFFER_MS } = {}) {
    this.now = now;
    this.timeoutBufferMs = timeoutBufferMs;
    this.operations = new Map();
  }

  /**
   * Register a new running operation.
   * @param {{ type: string, expectedDurationMs: number, ownerId?: number|string|null }} input
   * @returns {object} public snapshot of the new operation
   */
  create({ type, expectedDurationMs, ownerId = null }) {
    if (typeof type !== "string" || type.length === 0) {
      throw new TypeError("operation type is required");
    }
    if (!Number.isFinite(expectedDurationMs) || expectedDurationMs <= 0) {
      throw new TypeError("expectedDurationMs must be a positive number");
    }
    this.prune();

    const startedAt = this.now();
    const op = {
      id: randomUUID(),
      type,
      ownerId: ownerId ?? null,
      status: "running",
      percent: 0,
      stage: null,
      expectedDurationMs,
      startedAt,
      updatedAt: startedAt,
      finishedAt: null,
      error: null,
      result: null,
    };
    this.operations.set(op.id, op);
    return this.snapshot(op.id);
  }

  /** Record progress for a running operation. Percent is clamped to 0–100. */
  update(id, { percent, stage } = {}) {
    const op = this.operations.get(id);
    if (!op || op.status !== "running") return null;
    if (Number.isFinite(percent)) {
      op.percent = Math.min(100, Math.max(0, percent));
    }
    if (typeof stage === "string") op.stage = stage;
    op.updatedAt = this.now();
    return this.snapshot(id);
  }

  complete(id, result = null) {
    return this.finish(id, "completed", { result });
  }

  fail(id, error) {
    const message = error instanceof Error ? error.message : String(error ?? "unknown error");
    return this.finish(id, "failed", { error: message });
  }

  finish(id, status, { result = null, error = null } = {}) {
    const op = this.operations.get(id);
    if (!op || op.status !== "running") return null;
    const t = this.now();
    op.status = status;
    op.result = result;
    op.error = error;
    op.finishedAt = t;
    op.updatedAt = t;
    if (status === "completed") op.percent = 100;
    return this.snapshot(id);
  }

  get(id) {
    return this.operations.get(id) ?? null;
  }

  /** Operations with no owner are visible to everyone; owned ones only to their owner. */
  canView(id, userId) {
    const op = this.operations.get(id);
    if (!op) return false;
    return op.ownerId === null || op.ownerId === (userId ?? null);
  }

  /**
   * Public, serialisable view of an operation, including the ETA in seconds
   * and the client timeout the caller should use.
   */
  snapshot(id) {
    const op = this.operations.get(id);
    if (!op) return null;
    const t = op.finishedAt ?? this.now();
    const elapsedMs = Math.max(0, t - op.startedAt);
    const clientTimeoutMs = op.expectedDurationMs + this.timeoutBufferMs;
    return {
      id: op.id,
      type: op.type,
      status: op.status,
      percent: op.percent,
      stage: op.stage,
      etaSeconds: op.status === "running" ? estimateEtaSeconds(op, elapsedMs) : 0,
      elapsedSeconds: Math.round(elapsedMs / 1000),
      expectedDurationMs: op.expectedDurationMs,
      clientTimeoutMs,
      startedAt: new Date(op.startedAt).toISOString(),
      updatedAt: new Date(op.updatedAt).toISOString(),
      finishedAt: op.finishedAt ? new Date(op.finishedAt).toISOString() : null,
      error: op.error,
      result: op.result,
    };
  }

  /** Drop finished operations past retention, then the oldest finished ones if over the cap. */
  prune() {
    const cutoff = this.now() - FINISHED_RETENTION_MS;
    for (const [id, op] of this.operations) {
      if (op.finishedAt !== null && op.finishedAt < cutoff) this.operations.delete(id);
    }
    if (this.operations.size >= MAX_OPERATIONS) {
      const finished = [...this.operations.values()]
        .filter((op) => op.finishedAt !== null)
        .sort((a, b) => a.finishedAt - b.finishedAt);
      for (const op of finished) {
        if (this.operations.size < MAX_OPERATIONS) break;
        this.operations.delete(op.id);
      }
    }
  }
}

/**
 * ETA from observed progress when there is some, otherwise from the expected
 * duration. Never negative.
 */
export function estimateEtaSeconds(op, elapsedMs) {
  if (op.percent >= 100) return 0;
  if (op.percent > 0) {
    const remainingMs = (elapsedMs * (100 - op.percent)) / op.percent;
    return Math.max(0, Math.round(remainingMs / 1000));
  }
  return Math.max(0, Math.round((op.expectedDurationMs - elapsedMs) / 1000));
}

export const defaultOperationRegistry = new OperationRegistry();
