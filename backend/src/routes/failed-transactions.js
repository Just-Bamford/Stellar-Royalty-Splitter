import { Router } from "express";
import { requireAdminBearerToken } from "../middleware/admin-auth.js";
import { sendError } from "../error-response.js";
import { listFailedTransactions } from "../database/failed-transactions.js";
import { retryStoredFailure } from "../services/transaction-retry.js";
import { buildBatchOperations, BATCH_BUILD_OPERATION } from "./batch-distribute.js";

/**
 * Manual recovery for transactions that failed after automatic retries (#1636).
 * Rebuilds the stored payload with the same executor used on the request path.
 */
export const EXECUTORS = {
  [BATCH_BUILD_OPERATION]: (payload) => buildBatchOperations(payload.walletAddress, payload.operations),
};

export const failedTransactionsRouter = Router();

failedTransactionsRouter.use(requireAdminBearerToken);

failedTransactionsRouter.get("/", (req, res) => {
  const status = ["failed", "retried", "succeeded"].includes(req.query.status)
    ? req.query.status
    : "failed";
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
  res.json({ success: true, data: listFailedTransactions({ status, limit }) });
});

failedTransactionsRouter.post("/:id/retry", async (req, res, next) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id < 1) {
    return sendError(res, 400, "validation_failed", "id must be a positive integer");
  }
  try {
    const outcome = await retryStoredFailure(id, { executors: EXECUTORS });
    if (!outcome.found) {
      return sendError(res, 404, "not_found", "Failed transaction not found");
    }
    if (!outcome.retried) {
      return sendError(res, 409, "not_retryable", outcome.error ?? `Transaction is ${outcome.status}`);
    }
    return res.json({
      success: outcome.ok,
      failedTransactionId: id,
      attempts: outcome.attempts,
      status: outcome.ok ? "succeeded" : "failed",
    });
  } catch (err) {
    next(err);
  }
});
