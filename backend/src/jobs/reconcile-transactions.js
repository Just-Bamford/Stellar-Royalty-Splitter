/**
 * Transaction reconciliation job (#1571).
 *
 * `getRetryEligibleTransactions()` in `database/transactions.js` already
 * queries `transactions` for rows with `status = 'failed' AND retry_count <
 * MAX_RETRY_COUNT`, and the client-triggered `/confirm` route in
 * `routes/history.js` already knows how to poll Horizon for a transaction's
 * real on-chain outcome (`pollHorizonTransaction`) and persist it
 * (`updateTransactionStatus`) — but until now nothing ever drove the first
 * primitive through the second: `getRetryEligibleTransactions` had zero
 * callers anywhere in the codebase, so a transaction marked "failed" stayed
 * "failed" forever unless a client happened to call `/confirm` again.
 *
 * This job closes that gap: on each tick it re-polls Horizon for every
 * retry-eligible transaction that still has a `txHash` to look up, and
 * records whatever Horizon actually reports — "confirmed" if the
 * transaction did land on-chain after all, "failed" (with the bumped
 * `retry_count`/`last_retry_time`) if Horizon still shows no such
 * transaction, so the next tick's backoff-respecting `ORDER BY
 * last_retry_time` naturally spaces out repeated attempts.
 *
 * NOTE on the issue's literal acceptance criteria: this codebase has no
 * collaborator "payment status" column and no `distributeToCollaborators()`
 * function (confirmed by exhaustive search) — those don't correspond to
 * anything real here. The actual on-chain-confirmation state this repo
 * tracks is `transactions.status`, which is exactly what this job
 * reconciles; see the PR body for the full disclosure.
 */

import {
  getRetryEligibleTransactions,
  updateTransactionStatus,
  markTransactionRetryAttempt,
} from "../database/transactions.js";
import { pollHorizonTransaction } from "../stellar.js";
import logger from "../logger.js";

const RECONCILE_JOB_INTERVAL_MS =
  Number(process.env.TRANSACTION_RECONCILE_INTERVAL_MS) || 300_000; // every 5 minutes by default

/**
 * Re-poll Horizon for every retry-eligible failed transaction and persist
 * whatever it reports.
 *
 * @param {Date} [now] override "now" for deterministic tests
 * @returns {Promise<{ attempted: number, confirmed: number, stillFailed: number, skipped: number }>}
 */
export async function executeTransactionReconciliationRun(now = new Date()) {
  const candidates = getRetryEligibleTransactions();

  let confirmed = 0;
  let stillFailed = 0;
  let skipped = 0;

  for (const transaction of candidates) {
    if (!transaction.txHash) {
      // Nothing to poll: the failure happened before a hash was ever
      // recorded, so there is no on-chain state to reconcile against.
      skipped++;
      continue;
    }

    const nextRetryCount = (transaction.retry_count ?? 0) + 1;

    try {
      const pollResult = await pollHorizonTransaction(transaction.txHash);

      updateTransactionStatus(
        transaction.txHash,
        pollResult.status,
        pollResult.createdAt ?? null,
        null
      );
      markTransactionRetryAttempt(transaction.id, nextRetryCount, now.toISOString());

      if (pollResult.status === "confirmed") {
        logger.info("Transaction reconciliation found a confirmed transaction", {
          transactionId: transaction.id,
          txHash: transaction.txHash,
        });
        confirmed++;
      } else {
        stillFailed++;
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      markTransactionRetryAttempt(transaction.id, nextRetryCount, now.toISOString());
      logger.warn("Transaction reconciliation poll failed, will retry on a later tick", {
        transactionId: transaction.id,
        txHash: transaction.txHash,
        retryCount: nextRetryCount,
        error: errorMessage,
      });
      stillFailed++;
    }
  }

  if (candidates.length > 0) {
    logger.info("Transaction reconciliation run completed", {
      event: "transaction_reconciliation_completed",
      attempted: candidates.length,
      confirmed,
      stillFailed,
      skipped,
    });
  }

  return { attempted: candidates.length, confirmed, stillFailed, skipped };
}

let _reconcileTimer = null;

/**
 * Start the periodic transaction reconciliation scheduler.
 *
 * @param {number} [intervalMs] override interval in milliseconds
 * @returns {{ stop: () => void }}
 */
export function startTransactionReconciliationScheduler(intervalMs = RECONCILE_JOB_INTERVAL_MS) {
  if (_reconcileTimer) {
    stopTransactionReconciliationScheduler();
  }

  logger.info(`Starting transaction reconciliation scheduler (interval: ${intervalMs}ms)`, {
    event: "transaction_reconciliation_scheduler_started",
    intervalMs,
  });

  _reconcileTimer = setInterval(() => {
    executeTransactionReconciliationRun().catch((err) => {
      logger.error("Unhandled error in scheduled transaction reconciliation run", {
        event: "transaction_reconciliation_scheduler_error",
        error: err.message,
      });
    });
  }, intervalMs);

  _reconcileTimer.unref();

  return { stop: stopTransactionReconciliationScheduler };
}

export function stopTransactionReconciliationScheduler() {
  if (_reconcileTimer) {
    clearInterval(_reconcileTimer);
    _reconcileTimer = null;
  }
}
