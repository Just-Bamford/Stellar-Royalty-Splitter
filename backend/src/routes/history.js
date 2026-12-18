import express from "express";
import {
  getTransactionHistory,
  getTransactionCount,
  getTransactionHistoryCursor,
  getTransactionDetails,
  getTransactionById,
  getAuditLog,
  countAuditLog,
  updateTransactionStatus,
  updateTransactionHash,
  archiveContractEvents,
  getArchivePolicy,
  getArchivedEventCount,
  getArchivedEvents,
  updateArchivePolicy,
} from "../database/index.js";
import {
  validateContractId,
  validateContractIdMiddleware,
  parsePagination,
  parseCursorPagination,
  encodeCursor,
  validateTransactionDateRange,
  validateSortParams,
} from "../validation.js";
import { sendError } from "../error-response.js";
import { pollHorizonTransaction } from "../stellar.js";
import { deliverDistributeWebhooks } from "../webhook-delivery.js";
import { broadcastToContract } from "../websocket.js";
import logger from "../logger.js";
import { recordDistributionLatency, recordDistributionOutcomeMetric } from "../metrics.js";
import { cacheSet, cacheKey, TTL } from "../cache.js";

const router = express.Router();

const VALID_HISTORY_TYPES = ["distribute", "initialize"];

/**
 * Record the carbon footprint of a confirmed transaction and trigger
 * opted-in auto-offset purchases (#1064). Dynamic import keeps this route
 * decoupled from the carbon tracker; failures propagate to the caller's
 * .catch() so confirmation responses are never affected.
 */
async function recordCarbonFootprint(transaction) {
  const { recordTransactionFootprint, runAutoOffset } = await import(
    "../services/carbon-tracker.js"
  );
  recordTransactionFootprint({
    contractId: transaction.contractId,
    walletAddress: transaction.initiatorAddress,
    txHash: transaction.txHash,
    transactionId: transaction.id,
    operationCount: 1 + (transaction.payouts?.length ?? 0),
  });
  if (transaction.type === "distribute" || transaction.type === "secondary_distribute") {
    await runAutoOffset({
      contractId: transaction.contractId,
      payouts: (transaction.payouts ?? []).map((payout) => ({
        address: payout.collaboratorAddress,
        amountStroops: payout.amountReceived,
      })),
      txHash: transaction.txHash,
    });
  }
}

/**
 * Emit a signed `distribution.completed` event for a confirmed
 * distribution (#1059). Dynamic import keeps this route decoupled from
 * the webhook manager; failures propagate to the caller's .catch().
 */
async function emitDistributionCompleted(transaction) {
  const { emitWebhookEvent } = await import("../services/webhook-manager.js");
  await emitWebhookEvent({
    contractId: transaction.contractId,
    event: "distribution.completed",
    data: {
      transactionHash: transaction.txHash,
      tokenId: transaction.tokenId,
      requestedAmount: transaction.requestedAmount,
      status: transaction.status,
      recipients: (transaction.payouts ?? []).map((payout) => ({
        address: payout.collaboratorAddress,
        amount: payout.amountReceived,
      })),
      timestamp: transaction.blockTime ?? transaction.timestamp,
    },
  });
}

// Exported for direct unit testing (#1188) without pulling in this route
// module's full dependency graph (database, Horizon polling, metrics).
export async function emitSecondaryDistributionCompleted(transaction) {
  const { emitWebhookEvent } = await import("../services/webhook-manager.js");
  await emitWebhookEvent({
    contractId: transaction.contractId,
    event: "distribution.completed",
    data: {
      transactionHash: transaction.txHash,
      // Secondary royalty transactions are recorded by POST
      // /api/secondary-royalty using the `saleToken` field (see
      // secondary-royalty.js), not `tokenId` — `transaction.tokenId` is
      // never populated for these rows. Preferring `saleToken` fixes the
      // webhook payload while staying backwards-compatible with any record
      // that did store it under `tokenId` (#1188).
      tokenId: transaction.saleToken ?? transaction.tokenId,
      kind: "secondary",
      requestedAmount: transaction.requestedAmount,
      status: transaction.status,
      timestamp: transaction.blockTime ?? transaction.timestamp,
    },
  });
}

async function emitContractStatusChanged(transaction, previousInitialized, newInitialized) {
  const { emitWebhookEvent } = await import("../services/webhook-manager.js");
  await emitWebhookEvent({
    contractId: transaction.contractId,
    event: "contract.status.changed",
    data: {
      transactionHash: transaction.txHash,
      previousStatus: { initialized: previousInitialized },
      newStatus: { initialized: newInitialized },
      timestamp: transaction.blockTime ?? transaction.timestamp,
    },
  });
}

/**
 * GET /api/history/:contractId
 * Get transaction history for a contract.
 * Query params: limit (default 50, max 100), offset (default 0), type (distribute|initialize)
 */
router.get("/history/:contractId", validateContractIdMiddleware, (req, res) => {
  try {
    const { contractId } = req.params;
    if (!validateContractId(contractId, res)) return;

    const { type, recipient, startDate, endDate, sortBy, sortOrder } = req.query;

    if (type !== undefined && !VALID_HISTORY_TYPES.includes(type)) {
      return sendError(
        res,
        400,
        "invalid_query_parameter",
        `type must be one of: ${VALID_HISTORY_TYPES.join(", ")}`
      );
    }

    const dateRangeResult = validateTransactionDateRange(startDate, endDate);
    if (!dateRangeResult.valid) {
      return sendError(res, 400, "invalid_date_range", dateRangeResult.error);
    }

    const sortResult = validateSortParams(sortBy, sortOrder);
    if (!sortResult.valid) {
      return sendError(res, 400, "invalid_sort_parameter", sortResult.error);
    }

    const filters = {};
    if (type) filters.type = type;
    if (recipient) filters.recipient = recipient;
    if (startDate) filters.startDate = startDate;
    if (endDate) filters.endDate = endDate;
    if (sortResult.sortBy) filters.sortBy = sortResult.sortBy;
    if (sortResult.sortOrder) filters.sortOrder = sortResult.sortOrder;

    // Support cursor-based pagination via `cursor` param; fall back to offset/limit
    if (req.query.cursor) {
      const cursorPag = parseCursorPagination(req.query, res, 50, 100);
      if (!cursorPag) return;

      const { data, nextCursor } = getTransactionHistoryCursor(
        contractId, cursorPag.limit, cursorPag.cursor, filters
      );

      const body = {
        success: true,
        data,
        pagination: {
          limit: cursorPag.limit,
          nextCursor: nextCursor ? encodeCursor(nextCursor.timestamp, nextCursor.id) : null,
          hasMore: nextCursor !== null,
        },
      };

      const key = cacheKey("history", contractId, cursorPag.limit, req.query.cursor, JSON.stringify(filters));
      cacheSet(key, body, TTL.history);
      return res.json(body);
    }

    // Legacy offset/limit pagination (deprecated)
    const pagination = parsePagination(req.query, res, 50, 100);
    if (!pagination) return;
    const { limit, offset } = pagination;

    const history = getTransactionHistory(contractId, limit, offset, filters);
    const total = getTransactionCount(contractId, filters);

    const body = {
      success: true,
      data: history,
      pagination: {
        limit,
        offset,
        total,
        hasNextPage: offset + limit < total,
        hasPrevPage: offset > 0,
      },
      _deprecated: "Use cursor-based pagination: pass `cursor` from previous response's nextCursor",
    };

    const key = cacheKey("history", contractId, limit, offset, JSON.stringify(filters));
    cacheSet(key, body, TTL.history);
    res.json(body);
  } catch (error) {
    logger.error("Error fetching transaction history:", error);
    sendError(
      res,
      500,
      "internal_server_error",
      error.message ?? "Failed to fetch transaction history"
    );
  }
});

/**
 * GET /api/archive/policy
 * Get contract event archive retention policy.
 */
router.get("/archive/policy", (_req, res) => {
  try {
    res.json({
      success: true,
      data: getArchivePolicy(),
    });
  } catch (error) {
    logger.error("Error fetching archive policy:", error);
    sendError(res, 500, "internal_server_error", error.message ?? "Failed to fetch archive policy");
  }
});

/**
 * POST /api/archive/policy
 * Update contract event archive retention policy.
 */
router.post("/archive/policy", (req, res) => {
  try {
    const { enabled, retentionDays } = req.body ?? {};

    if (enabled != null && typeof enabled !== "boolean") {
      return sendError(res, 400, "bad_request", "enabled must be a boolean");
    }

    if (retentionDays != null) {
      const parsedRetentionDays = Number.parseInt(retentionDays, 10);
      if (!Number.isInteger(parsedRetentionDays) || parsedRetentionDays <= 0) {
        return sendError(res, 400, "bad_request", "retentionDays must be a positive integer");
      }
    }

    res.json({
      success: true,
      data: updateArchivePolicy({ enabled, retentionDays }),
    });
  } catch (error) {
    logger.error("Error updating archive policy:", error);
    sendError(
      res,
      500,
      "internal_server_error",
      error.message ?? "Failed to update archive policy"
    );
  }
});

/**
 * POST /api/archive/run
 * Archive old contract events according to the configured policy.
 */
router.post("/archive/run", (req, res) => {
  try {
    const { batchSize } = req.body ?? {};
    const parsedBatchSize = batchSize == null ? undefined : Number.parseInt(batchSize, 10);

    if (batchSize != null && (!Number.isInteger(parsedBatchSize) || parsedBatchSize <= 0)) {
      return sendError(res, 400, "bad_request", "batchSize must be a positive integer");
    }

    res.json({
      success: true,
      data: archiveContractEvents({ batchSize: parsedBatchSize }),
    });
  } catch (error) {
    logger.error("Error archiving contract events:", error);
    sendError(
      res,
      500,
      "internal_server_error",
      error.message ?? "Failed to archive contract events"
    );
  }
});

/**
 * GET /api/archive/:contractId
 * Query archived contract events.
 * Query params: limit (default 50), offset (default 0)
 */
router.get("/archive/:contractId", validateContractIdMiddleware, (req, res) => {
  try {
    const { contractId } = req.params;
    if (!validateContractId(contractId, res)) return;

    const pagination = parsePagination(req.query, res, 50, 200);
    if (!pagination) return;
    const { limit, offset } = pagination;

    const archive = getArchivedEvents(contractId, limit, offset);
    const total = getArchivedEventCount(contractId);

    res.json({
      success: true,
      data: archive,
      pagination: { limit, offset, total },
    });
  } catch (error) {
    logger.error("Error fetching archived contract events:", error);
    sendError(
      res,
      500,
      "internal_server_error",
      error.message ?? "Failed to fetch archived events"
    );
  }
});

/**
 * GET /api/transaction/:txHash
 * Get details of a specific transaction including all payouts
 */
router.get("/transaction/:txHash", (req, res) => {
  try {
    const { txHash } = req.params;

    const transaction = getTransactionDetails(txHash);

    if (!transaction) {
      return sendError(res, 404, "not_found", "Transaction not found");
    }

    res.json({
      success: true,
      data: transaction,
    });
  } catch (error) {
    logger.error("Error fetching transaction details:", error);
    sendError(
      res,
      500,
      "internal_server_error",
      error.message ?? "Failed to fetch transaction details"
    );
  }
});

// SQLite CURRENT_TIMESTAMP is UTC without a zone suffix ("YYYY-MM-DD HH:MM:SS").
function parseSqliteTimestamp(value) {
  if (typeof value !== "string" || !value) return null;
  const iso = value.includes("T") ? value : value.replace(" ", "T");
  const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * POST /api/transaction/confirm/:txHash
 * Poll Horizon for ledger confirmation (#297), update the DB, and fire
 * distribute-completion webhooks (#295).
 */
router.post("/transaction/confirm/:txHash", async (req, res) => {
  try {
    const { txHash } = req.params;
    const { blockTime, errorMessage, transactionId } = req.body;

    // Validate transaction hash format (64 hex characters)
    if (!/^[0-9a-fA-F]{64}$/.test(txHash)) {
      return sendError(
        res,
        400,
        "invalid_transaction_hash",
        "Invalid transaction hash format. Expected 64 hexadecimal characters."
      );
    }

    let existing = getTransactionDetails(txHash);

    if (!existing && transactionId != null) {
      const parsedId = parseInt(transactionId, 10);
      if (Number.isNaN(parsedId) || parsedId <= 0) {
        return sendError(res, 400, "invalid_transaction_id", "Invalid transactionId");
      }

      const pending = getTransactionById(parsedId);
      if (!pending) {
        return sendError(res, 404, "not_found", "Transaction not found");
      }

      if (pending.status !== "pending") {
        return sendError(res, 409, "conflict", `Transaction already ${pending.status}`);
      }

      if (pending.txHash && pending.txHash !== txHash) {
        return sendError(res, 409, "conflict", "Transaction is already linked to a different hash");
      }

      updateTransactionHash(parsedId, txHash);
      existing = getTransactionDetails(txHash);
    }

    if (!existing) {
      return sendError(res, 404, "not_found", "Transaction not found");
    }

    // Prevent overwriting already-settled transactions
    if (existing.status !== "pending") {
      return sendError(res, 409, "conflict", `Transaction already ${existing.status}`);
    }

    let pollResult;
    try {
      pollResult = await pollHorizonTransaction(txHash);
    } catch (error) {
      const status = error?.status ?? 504;
      return sendError(
        res,
        status,
        undefined,
        error?.message ?? "Failed to confirm transaction on Horizon"
      );
    }

    updateTransactionStatus(
      txHash,
      pollResult.status,
      blockTime ?? pollResult.createdAt ?? null,
      errorMessage ?? null
    );

    const confirmed = getTransactionDetails(txHash);

    if (existing.type === "distribute") {
      recordDistributionOutcomeMetric(pollResult.status === "confirmed" ? "confirmed" : "failed");
      const recordedAt = parseSqliteTimestamp(existing.timestamp);
      if (pollResult.status === "confirmed" && recordedAt !== null) {
        recordDistributionLatency("submission", Date.now() - recordedAt);
      }
    }

    if (pollResult.status === "confirmed" && confirmed?.type === "distribute") {
      deliverDistributeWebhooks(confirmed);
      // Real-time subscribers (earnings counters, notification panel) learn the
      // distribution actually completed only now that it is confirmed on-chain
      // (#1177). routes/distribute.js emits `distribution_pending` earlier.
      broadcastToContract(confirmed.contractId, {
        type: "distribution_completed",
        contractId: confirmed.contractId,
        transactionId: confirmed.id,
        txHash,
        ledger: pollResult.ledger ?? null,
        timestamp: new Date().toISOString(),
        requestedAmount: confirmed.requestedAmount ?? null,
        tokenId: confirmed.tokenId ?? null,
      });
      // Advanced webhook system (#1059): fan out the signed
      // `distribution.completed` event to subscribed webhooks. Fail-open —
      // delivery problems must never fail the confirmation response.
      emitDistributionCompleted(confirmed).catch((err) => {
        logger.error("Fire-and-forget hook emitDistributionCompleted failed", {
          hook: "emitDistributionCompleted",
          txHash,
          contractId: confirmed.contractId,
          error: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : undefined,
        });
      });
    }

    if (pollResult.status === "confirmed" && confirmed?.type === "secondary_distribute") {
      // Secondary royalty distributions complete here (#1059).
      emitSecondaryDistributionCompleted(confirmed).catch((err) => {
        logger.error("Fire-and-forget hook emitSecondaryDistributionCompleted failed", {
          hook: "emitSecondaryDistributionCompleted",
          txHash,
          contractId: confirmed.contractId,
          error: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : undefined,
        });
      });
    }

    if (pollResult.status === "confirmed" && confirmed?.type === "initialize") {
      // The contract moved from uninitialized to initialized (#1059).
      emitContractStatusChanged(confirmed, false, true).catch((err) => {
        logger.error("Fire-and-forget hook emitContractStatusChanged failed", {
          hook: "emitContractStatusChanged",
          txHash,
          contractId: confirmed.contractId,
          error: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : undefined,
        });
      });
    }

    if (pollResult.status === "confirmed" && confirmed) {
      // Carbon tracking (#1064): record the transaction footprint and run
      // opted-in auto-offsets. Fail-open — never fail the confirmation.
      recordCarbonFootprint(confirmed).catch((err) => {
        logger.error("Fire-and-forget hook recordCarbonFootprint failed", {
          hook: "recordCarbonFootprint",
          txHash,
          contractId: confirmed.contractId,
          error: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : undefined,
        });
      });
    }

    res.json({
      success: true,
      status: pollResult.status,
      ledger: pollResult.ledger ?? null,
      message: `Transaction ${txHash.substring(0, 8)}... marked as ${pollResult.status}`,
    });
  } catch (error) {
    logger.error("Error updating transaction status:", error);
    sendError(
      res,
      500,
      "internal_server_error",
      error.message ?? "Failed to update transaction status"
    );
  }
});

/**
 * GET /api/audit/:contractId
 * Get audit log for a contract
 * Query params: limit (default 50), offset (default 0), action, user, startDate, endDate, search
 */
router.get("/audit/:contractId", validateContractIdMiddleware, (req, res) => {
  try {
    const { contractId } = req.params;
    if (!validateContractId(contractId, res)) return;

    const pagination = parsePagination(req.query, res, 50, 200);
    if (!pagination) return;
    const { limit, offset } = pagination;

    const { action, user, startDate, endDate, search } = req.query;

    const filters = {};
    if (action) filters.action = action;
    if (user) filters.user = user;
    if (startDate) filters.startDate = startDate;
    if (endDate) filters.endDate = endDate;
    if (search) filters.search = search;

    const auditLog = getAuditLog(contractId, limit, offset, filters);
    const total = countAuditLog(contractId, filters);

    res.json({
      success: true,
      data: auditLog,
      pagination: { limit, offset, total },
    });
  } catch (error) {
    logger.error("Error fetching audit log:", error);
    sendError(res, 500, "internal_server_error", error.message ?? "Failed to fetch audit log");
  }
});

// NOTE: There is intentionally no public POST /api/audit/:contractId route.
// Audit entries must only ever be written server-side as a side effect of a
// real configuration/administrative action (see buildAndRecordTransaction in
// ./_shared.js and the addAuditLog(...) calls in initialize.js, distribute.js,
// and secondary-royalty.js). Accepting an audit entry directly from a client
// request body — as a prior version of this endpoint did — would let anyone
// forge arbitrary history against a contract. The GET route below remains the
// only public audit surface, and it is read-only.

export default router;
