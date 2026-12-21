/**
 * Automatic retry for transient transaction-building failures, with manual
 * retry for failures that stay failed.
 *
 *   - Transient failures (network errors, timeouts, HTTP 408/429/5xx) are retried
 *     with exponential backoff: base * 2^(attempt-1), i.e. 1s, 2s, 4s by default,
 *     capped at maxRetries (default 3, env TX_MAX_RETRIES) and at maxDelayMs.
 *   - Non-transient failures (validation, other 4xx) are never retried.
 *   - Every attempt is written to the audit trail.
 *   - A failure that is not recovered is stored in failed_transactions so it can
 *     be retried manually, and the wallet owner gets a notification with the
 *     final status.
 *
 * Only operations that do not submit a transaction should be wrapped here. A
 * submission retried after an ambiguous timeout could apply twice.
 *
 * Sleep, audit, notify and storage are injectable so tests can drive the retry
 * sequence without real timers or a database.
 */

import logger from "../logger.js";
import { recordAuditEvent } from "./audit-trail.js";
import { createNotification } from "../database/notifications.js";
import {
  createFailedTransaction,
  getFailedTransaction,
  updateFailedTransaction,
} from "../database/failed-transactions.js";

export const DEFAULT_MAX_RETRIES = 3;
export const DEFAULT_BASE_DELAY_MS = 1000;
export const DEFAULT_MAX_DELAY_MS = 16000;

const TRANSIENT_ERROR_CODES = new Set([
  "ETIMEDOUT",
  "ESOCKETTIMEDOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
]);

export function getRetryConfig(env = process.env) {
  const maxRetries = Number.parseInt(env.TX_MAX_RETRIES, 10);
  const baseDelayMs = Number.parseInt(env.TX_RETRY_BASE_DELAY_MS, 10);
  return {
    maxRetries: Number.isFinite(maxRetries) && maxRetries >= 0 ? maxRetries : DEFAULT_MAX_RETRIES,
    baseDelayMs: Number.isFinite(baseDelayMs) && baseDelayMs > 0 ? baseDelayMs : DEFAULT_BASE_DELAY_MS,
    maxDelayMs: DEFAULT_MAX_DELAY_MS,
  };
}

/** True for network failures, timeouts and HTTP 408/429/5xx. */
export function isTransientError(error) {
  if (!error) return false;
  const status = Number(error.status ?? error.statusCode ?? error.response?.status);
  if (Number.isFinite(status)) {
    return status >= 500 || status === 408 || status === 429;
  }
  if (TRANSIENT_ERROR_CODES.has(error.code)) return true;
  return error.name === "TimeoutError";
}

/** Delay before retry number `retryIndex` (1-based): 1s, 2s, 4s, ... capped. */
export function retryDelayMs(retryIndex, config = getRetryConfig()) {
  const delay = config.baseDelayMs * 2 ** (retryIndex - 1);
  return Math.min(delay, config.maxDelayMs);
}

const defaultDeps = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  audit: (event) => recordAuditEvent({
    eventType: event.eventType,
    actor: event.walletAddress ?? null,
    contractId: event.contractId ?? null,
    payload: event.payload,
  }),
  notify: (notification) => {
    if (!notification.walletAddress) return null;
    return createNotification(notification);
  },
  store: (record) => createFailedTransaction(record),
  update: (id, changes) => updateFailedTransaction(id, changes),
  get: (id) => getFailedTransaction(id),
};

function describeError(error) {
  return (error?.message ?? String(error)).slice(0, 500);
}

function auditPayload(operationType, attempt, extra) {
  return { operationType, attempt, ...extra };
}

/**
 * Run `operation` with automatic retry.
 *
 * @param {object} args
 * @param {(attempt: number) => Promise<any>} args.operation
 * @param {string} args.operationType   Stable name, used by manual retry executors.
 * @param {object} [args.context]       { walletAddress, contractId, payload }
 * @param {object} [args.config]        Output of getRetryConfig().
 * @param {object} [args.deps]          Injectable sleep/audit/notify/store/update.
 * @returns {Promise<{ok: true, value: any, attempts: number}
 *   | {ok: false, error: Error, attempts: number, failedTransactionId: number}>}
 */
export async function runWithRetry({
  operation,
  operationType,
  context = {},
  config = getRetryConfig(),
  deps = {},
}) {
  const d = { ...defaultDeps, ...deps };
  const maxAttempts = config.maxRetries + 1;
  const base = {
    walletAddress: context.walletAddress ?? null,
    contractId: context.contractId ?? null,
  };
  let attempt = 0;

  for (;;) {
    attempt += 1;
    try {
      const value = await operation(attempt);
      d.audit({
        ...base,
        eventType: "transaction_attempt",
        payload: auditPayload(operationType, attempt, { outcome: "success" }),
      });
      if (attempt > 1) {
        d.notify({
          walletAddress: base.walletAddress,
          type: "system",
          title: "Transaction recovered",
          message: `${operationType} succeeded after ${attempt} attempts.`,
          data: { operationType, attempts: attempt, contractId: base.contractId },
        });
      }
      return { ok: true, value, attempts: attempt };
    } catch (error) {
      const transient = isTransientError(error);
      const willRetry = transient && attempt < maxAttempts;
      const errorMessage = describeError(error);

      d.audit({
        ...base,
        eventType: "transaction_attempt",
        payload: auditPayload(operationType, attempt, {
          outcome: willRetry ? "retry_scheduled" : "failed",
          transient,
          errorMessage,
        }),
      });

      if (willRetry) {
        const delayMs = retryDelayMs(attempt, config);
        logger.warn("Transient transaction failure, retrying", {
          event: "transaction_retry_scheduled",
          operationType,
          attempt,
          delayMs,
        });
        await d.sleep(delayMs);
        continue;
      }

      let failedTransactionId = context.failedTransactionId ?? null;
      if (failedTransactionId) {
        d.update(failedTransactionId, { attempts: attempt, errorMessage, status: "failed" });
      } else {
        failedTransactionId = d.store({
          operationType,
          walletAddress: base.walletAddress,
          contractId: base.contractId,
          payload: context.payload ?? {},
          errorMessage,
          attempts: attempt,
        });
      }

      d.notify({
        walletAddress: base.walletAddress,
        type: "payment_failed",
        title: "Transaction failed",
        message: `${operationType} failed after ${attempt} attempt(s). It can be retried.`,
        data: { operationType, attempts: attempt, failedTransactionId, contractId: base.contractId },
      });

      return { ok: false, error, attempts: attempt, failedTransactionId };
    }
  }
}

/**
 * Retry a stored failure. `executors` maps operationType to an async function
 * that takes the stored payload and rebuilds the transaction.
 */
export async function retryStoredFailure(id, { executors, config = getRetryConfig(), deps = {} }) {
  const d = { ...defaultDeps, ...deps };
  const record = d.get(id);
  if (!record) return { found: false };
  if (record.status !== "failed") return { found: true, status: record.status, retried: false };

  const executor = executors?.[record.operationType];
  if (!executor) {
    return { found: true, retried: false, error: `No executor for ${record.operationType}` };
  }

  d.update(id, { status: "retried" });
  const outcome = await runWithRetry({
    operation: () => executor(record.payload),
    operationType: record.operationType,
    context: {
      walletAddress: record.walletAddress,
      contractId: record.contractId,
      payload: record.payload,
      failedTransactionId: id,
    },
    config,
    deps: d,
  });

  if (outcome.ok) {
    d.update(id, { status: "succeeded", attempts: outcome.attempts, errorMessage: null });
  }
  return { found: true, retried: true, ...outcome, failedTransactionId: id };
}
