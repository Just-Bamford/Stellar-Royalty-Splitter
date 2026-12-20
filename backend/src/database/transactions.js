/**
 * Transaction tracking and distribution payout functions.
 * Handles recording, updating, and querying transactions and their related payouts.
 */

import { db, countWrite } from "./core.js";
import { recordCollaboratorPayout } from "../metrics.js";
import { recordAuditEvent } from "../services/audit-trail.js";
import { decryptField } from "../crypto/encryption.js";
import { toSqliteUtc, toUtcIso } from "../time.js";

const PAYOUT_AMOUNT_FIELD = "distribution_payouts.amountReceived";

/**
 * Exponential backoff delays in milliseconds for each retry attempt.
 * retry_count 0 -> wait 1m, retry_count 1 -> wait 5m, retry_count 2 -> wait 15m
 */
export const RETRY_BACKOFF_MS = [60_000, 300_000, 900_000];
export const MAX_RETRY_COUNT = 3;

export function recordTransaction(contractId, type, initiatorAddress, data) {
  const { requestedAmount, tokenId } = data;

  const stmt = db.prepare(`
    INSERT INTO transactions 
    (contractId, type, initiatorAddress, requestedAmount, tokenId, status)
    VALUES (?, ?, ?, ?, ?, 'pending')
  `);

  const result = stmt.run(contractId, type, initiatorAddress, requestedAmount, tokenId);
  countWrite();
  recordAuditEvent({
    eventType: "transaction_recorded",
    actor: initiatorAddress,
    contractId,
    payload: {
      transactionId: result.lastInsertRowid,
      type,
      requestedAmount,
      tokenId,
      status: "pending",
    },
  });
  return result.lastInsertRowid;
}

/**
 * Allowed transaction status moves (#1608). A status update only applies
 * when the row is still in one of the listed "from" states, checked in the
 * same UPDATE statement, so two concurrent confirmations cannot both win.
 * `failed -> pending` is the retry path.
 */
export const TRANSACTION_STATUS_TRANSITIONS = Object.freeze({
  pending: Object.freeze(["confirmed", "failed"]),
  failed: Object.freeze(["pending"]),
  confirmed: Object.freeze([]),
});

/** States a transaction may move to `status` from. */
export function allowedPreviousStatuses(status) {
  return Object.entries(TRANSACTION_STATUS_TRANSITIONS)
    .filter(([, next]) => next.includes(status))
    .map(([from]) => from);
}

function isUniqueViolation(err) {
  return (
    err?.code === "SQLITE_CONSTRAINT_UNIQUE" ||
    err?.code === "SQLITE_CONSTRAINT_PRIMARYKEY" ||
    /UNIQUE constraint failed/i.test(err?.message ?? "")
  );
}

/**
 * Links an on-chain hash to a pending transaction. The UPDATE only matches a
 * row that is still pending and either unlinked or already linked to this
 * same hash, so concurrent requests cannot attach two different hashes.
 *
 * @returns {boolean} true when the transaction now carries `txHash`
 */
export function updateTransactionHash(transactionId, txHash) {
  const stmt = db.prepare(`
    UPDATE transactions
    SET txHash = ?
    WHERE id = ?
      AND status = 'pending'
      AND (txHash IS NULL OR txHash = ?)
  `);

  let result;
  try {
    result = stmt.run(txHash, transactionId, txHash);
  } catch (err) {
    // transactions.txHash is UNIQUE: the hash already belongs to another row.
    if (isUniqueViolation(err)) return false;
    throw err;
  }
  if (!result || result.changes === 0) return false;

  countWrite();
  recordAuditEvent({ eventType: "transaction_hash_linked", payload: { transactionId, txHash } });
  return true;
}

/**
 * Moves a transaction to `status` if, and only if, its current status allows
 * it (see TRANSACTION_STATUS_TRANSITIONS). The check and the write are a
 * single statement, so it is atomic even across connections.
 *
 * @param {string} txHash
 * @param {"pending"|"confirmed"|"failed"} status
 * @param {string|null} [blockTime]
 * @param {string|null} [errorMessage]
 * @param {{ expectedStatus?: string }} [options] - restrict the move to one prior state
 * @returns {boolean} true when this call performed the transition
 */
export function updateTransactionStatus(
  txHash,
  status,
  blockTime = null,
  errorMessage = null,
  { expectedStatus } = {}
) {
  const allowedFrom = expectedStatus
    ? allowedPreviousStatuses(status).filter((from) => from === expectedStatus)
    : allowedPreviousStatuses(status);
  if (allowedFrom.length === 0) return false;

  const placeholders = allowedFrom.map(() => "?").join(", ");
  const stmt = db.prepare(`
    UPDATE transactions
    SET status = ?, blockTime = ?, errorMessage = ?
    WHERE txHash = ? AND status IN (${placeholders})
  `);

  const result = stmt.run(status, toUtcIso(blockTime) ?? blockTime, errorMessage, txHash, ...allowedFrom);
  if (!result || result.changes === 0) return false;

  countWrite();
  recordAuditEvent({
    eventType: "transaction_status_changed",
    payload: { txHash, status, blockTime, errorMessage },
  });
  return true;
}

/**
 * Records a collaborator payout once per (transaction, collaborator). The
 * existence check and the insert run in one IMMEDIATE transaction, and the
 * UNIQUE index on (transactionId, collaboratorAddress) catches a writer on
 * another connection, so a replayed or concurrent request cannot pay twice.
 * Metrics, audit and reputation side effects only run for the first insert.
 *
 * @returns {{ inserted: boolean, id: number|null }}
 */
export function addDistributionPayout(
  transactionId,
  contractId,
  collaboratorAddress,
  amountReceived
) {
  const findExisting = db.prepare(`
    SELECT id FROM distribution_payouts_encrypted
    WHERE transactionId = ? AND collaboratorAddress = ?
  `);
  const insert = db.prepare(`
    INSERT INTO distribution_payouts
    (transactionId, contractId, collaboratorAddress, amountReceived)
    VALUES (?, ?, ?, ?)
  `);

  const record = db.transaction(() => {
    const existing = findExisting.get(transactionId, collaboratorAddress);
    if (existing) return { inserted: false, id: existing.id };
    insert.run(transactionId, contractId, collaboratorAddress, amountReceived);
    const row = findExisting.get(transactionId, collaboratorAddress);
    return { inserted: true, id: row?.id ?? null };
  });

  let outcome;
  try {
    outcome = record.immediate();
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    outcome = { inserted: false, id: findExisting.get(transactionId, collaboratorAddress)?.id ?? null };
  }
  if (!outcome.inserted) return outcome;

  countWrite();
  recordCollaboratorPayout(contractId, collaboratorAddress, amountReceived);
  recordAuditEvent({
    eventType: "distribution_payout_recorded",
    actor: collaboratorAddress,
    contractId,
    payload: { transactionId, amountReceived },
  });

  // Update collaborator reputation after successful payout (#962)
  import("./reputation.js")
    .then(({ updateReputationAfterPayout }) => {
      updateReputationAfterPayout(
        collaboratorAddress,
        contractId,
        amountReceived,
        new Date().toISOString()
      );
    })
    .catch((err) => {
      import("../logger.js").then(({ default: logger }) => {
        logger.warn("Failed to update reputation after payout", {
          error: err.message,
        });
      });
    });

  return outcome;
}

/** Find exact payout amounts by a per-contract keyed index without decrypting the candidate rows. */
export function findPayoutsByAmount(contractId, amountReceived) {
  const rows = db
    .prepare(
      `
    SELECT id, transactionId, contractId, collaboratorAddress, amountReceived
    FROM distribution_payouts_encrypted
    WHERE amountReceivedHash = field_blind_index(?, ?, '${PAYOUT_AMOUNT_FIELD}')
  `
    )
    .all(String(amountReceived), contractId);

  return rows.map((row) => ({
    ...row,
    amountReceived: decryptField(row.amountReceived, contractId, PAYOUT_AMOUNT_FIELD),
  }));
}

export function getTransactionCount(contractId, filters = {}) {
  const conditions = ["t.contractId = ?"];
  const params = [contractId];

  if (filters.type) {
    conditions.push("t.type = ?");
    params.push(filters.type);
  }

  if (filters.recipient) {
    conditions.push(
      "EXISTS (SELECT 1 FROM distribution_payouts dp2 WHERE dp2.transactionId = t.id AND dp2.collaboratorAddress LIKE ?)"
    );
    params.push(`%${filters.recipient}%`);
  }

  if (filters.startDate) {
    conditions.push("t.timestamp >= ?");
    params.push(toSqliteUtc(filters.startDate) ?? filters.startDate);
  }

  if (filters.endDate) {
    conditions.push("t.timestamp <= ?");
    params.push(toSqliteUtc(filters.endDate) ?? filters.endDate);
  }

  const stmt = db.prepare(
    `SELECT COUNT(*) as total FROM transactions t WHERE ${conditions.join(" AND ")}`
  );
  return stmt.get(...params).total;
}

export function getTransactionHistory(contractId, limit = 50, offset = 0, filters = {}) {
  const conditions = ["t.contractId = ?"];
  const params = [contractId];

  if (filters.type) {
    conditions.push("t.type = ?");
    params.push(filters.type);
  }

  if (filters.recipient) {
    conditions.push(
      "EXISTS (SELECT 1 FROM distribution_payouts dp2 WHERE dp2.transactionId = t.id AND dp2.collaboratorAddress LIKE ?)"
    );
    params.push(`%${filters.recipient}%`);
  }

  if (filters.startDate) {
    conditions.push("t.timestamp >= ?");
    params.push(toSqliteUtc(filters.startDate) ?? filters.startDate);
  }

  if (filters.endDate) {
    conditions.push("t.timestamp <= ?");
    params.push(toSqliteUtc(filters.endDate) ?? filters.endDate);
  }

  const stmt = db.prepare(`
    SELECT
      t.id,
      t.txHash,
      t.contractId,
      t.type,
      t.initiatorAddress,
      t.requestedAmount,
      t.tokenId,
      t.timestamp,
      t.blockTime,
      t.status,
      t.errorMessage,
      t.retry_count,
      t.last_retry_time,
      COUNT(dp.id) as payoutCount
    FROM transactions t
    LEFT JOIN distribution_payouts dp ON t.id = dp.transactionId
    WHERE ${conditions.join(" AND ")}
    GROUP BY t.id
    ORDER BY t.timestamp DESC, t.id DESC
    LIMIT ? OFFSET ?
  `);

  return stmt.all(...params, limit, offset);
}

/**
 * Cursor-based pagination for transaction history.
 * Uses keyset pagination on (timestamp DESC, id DESC) for efficient deep paging.
 * @param {string} contractId
 * @param {number} limit
 * @param {{ timestamp: string, id: number } | null} cursor
 * @param {object} filters
 * @returns {{ data: Array, nextCursor: string | null }}
 */
export function getTransactionHistoryCursor(contractId, limit, cursor, filters = {}) {
  const conditions = ["t.contractId = ?"];
  const params = [contractId];

  if (filters.type) {
    conditions.push("t.type = ?");
    params.push(filters.type);
  }

  if (filters.recipient) {
    conditions.push(
      "EXISTS (SELECT 1 FROM distribution_payouts dp2 WHERE dp2.transactionId = t.id AND dp2.collaboratorAddress LIKE ?)"
    );
    params.push(`%${filters.recipient}%`);
  }

  if (filters.startDate) {
    conditions.push("t.timestamp >= ?");
    params.push(toSqliteUtc(filters.startDate) ?? filters.startDate);
  }

  if (filters.endDate) {
    conditions.push("t.timestamp <= ?");
    params.push(toSqliteUtc(filters.endDate) ?? filters.endDate);
  }

  if (cursor) {
    conditions.push("(t.timestamp < ? OR (t.timestamp = ? AND t.id < ?))");
    params.push(cursor.timestamp, cursor.timestamp, cursor.id);
  }

  const stmt = db.prepare(`
    SELECT
      t.id,
      t.txHash,
      t.contractId,
      t.type,
      t.initiatorAddress,
      t.requestedAmount,
      t.tokenId,
      t.timestamp,
      t.blockTime,
      t.status,
      t.errorMessage,
      t.retry_count,
      t.last_retry_time,
      COUNT(dp.id) as payoutCount
    FROM transactions t
    LEFT JOIN distribution_payouts dp ON t.id = dp.transactionId
    WHERE ${conditions.join(" AND ")}
    GROUP BY t.id
    ORDER BY t.timestamp DESC, t.id DESC
    LIMIT ?
  `);

  const data = stmt.all(...params, limit + 1);
  const hasMore = data.length > limit;
  const rows = hasMore ? data.slice(0, limit) : data;
  const nextCursor =
    hasMore && rows.length > 0
      ? { timestamp: rows[rows.length - 1].timestamp, id: rows[rows.length - 1].id }
      : null;

  return { data: rows, nextCursor };
}

export function getTransactionById(transactionId) {
  const stmt = db.prepare(`
    SELECT
      t.id,
      t.txHash,
      t.contractId,
      t.type,
      t.initiatorAddress,
      t.requestedAmount,
      t.tokenId,
      t.timestamp,
      t.blockTime,
      t.status,
      t.errorMessage,
      t.retry_count,
      t.last_retry_time
    FROM transactions t
    WHERE t.id = ?
  `);

  return stmt.get(transactionId) ?? null;
}

export function getTransactionDetails(txHash) {
  if (!txHash) return null;

  const stmt = db.prepare(`
    SELECT 
      t.id,
      t.txHash,
      t.contractId,
      t.type,
      t.initiatorAddress,
      t.requestedAmount,
      t.tokenId,
      t.timestamp,
      t.blockTime,
      t.status,
      t.errorMessage,
      t.retry_count,
      t.last_retry_time
    FROM transactions t
    WHERE t.txHash = ?
  `);

  let transaction = stmt.get(txHash);

  if (!transaction) {
    // Check contract_event_archive if transaction was archived
    const archiveStmt = db.prepare(`
      SELECT
        originalTransactionId as id,
        txHash,
        contractId,
        type,
        initiatorAddress,
        requestedAmount,
        tokenId,
        timestamp,
        blockTime,
        status,
        errorMessage,
        decrypt_field(payoutsJson, contractId, 'contract_event_archive.payoutsJson') as payoutsJson
      FROM contract_event_archive
      WHERE txHash = ?
    `);

    const archived = archiveStmt.get(txHash);
    if (!archived) {
      return null;
    }

    let rawPayouts = [];
    try {
      rawPayouts = JSON.parse(archived.payoutsJson || "[]");
    } catch (_) {
      rawPayouts = [];
    }

    transaction = {
      ...archived,
      payouts: rawPayouts,
      payoutsJson: undefined,
    };
  } else {
    const payoutsStmt = db.prepare(`
      SELECT collaboratorAddress, amountReceived
      FROM distribution_payouts
      WHERE transactionId = ?
    `);
    transaction.payouts = payoutsStmt.all(transaction.id);
  }

  // Calculate total payouts and share percentages per recipient
  const totalPayoutNum = (transaction.payouts || []).reduce(
    (acc, p) => acc + (parseFloat(p.amountReceived) || 0),
    0
  );

  const payoutsWithShares = (transaction.payouts || []).map((p) => {
    const amt = parseFloat(p.amountReceived) || 0;
    const sharePercentage =
      totalPayoutNum > 0 ? parseFloat(((amt / totalPayoutNum) * 100).toFixed(2)) : 0;
    return {
      ...p,
      sharePercentage,
    };
  });

  // Query edit history / audit log for this contract
  let auditHistory = [];
  try {
    const auditStmt = db.prepare(`
      SELECT id, contractId, action, user, details, timestamp
      FROM audit_log
      WHERE contractId = ?
      ORDER BY timestamp DESC
      LIMIT 20
    `);
    auditHistory = auditStmt.all(transaction.contractId).map((row) => {
      let details = null;
      try {
        details = JSON.parse(row.details || "{}");
      } catch (_) {
        details = row.details;
      }
      return { ...row, details };
    });
  } catch (_) {
    auditHistory = [];
  }

  // Construct structured Soroban contract events data
  const contractEvents = [
    {
      id: `evt-${transaction.id}-invoked`,
      type: "contract_invocation",
      contractId: transaction.contractId,
      topics: ["contract_call", transaction.type, transaction.contractId],
      data: {
        function: transaction.type,
        initiator: transaction.initiatorAddress,
        tokenId: transaction.tokenId || "XLM",
        requestedAmount: transaction.requestedAmount || "0",
        status: transaction.status,
      },
      timestamp: transaction.blockTime || transaction.timestamp,
    },
    {
      id: `evt-${transaction.id}-payouts`,
      type: "distribution_event",
      contractId: transaction.contractId,
      topics: ["royalty_split", "distribution_completed"],
      data: {
        totalDistributed: totalPayoutNum.toString(),
        recipientCount: payoutsWithShares.length,
        payoutsSummary: payoutsWithShares.map((p) => ({
          address: p.collaboratorAddress,
          amount: p.amountReceived,
          share: `${p.sharePercentage}%`,
        })),
      },
      timestamp: transaction.blockTime || transaction.timestamp,
    },
  ];

  return {
    ...transaction,
    payouts: payoutsWithShares,
    totalPayout: totalPayoutNum.toString(),
    auditHistory,
    contractEvents,
  };
}

export function getRetryEligibleTransactions(limit = 10) {
  const stmt = db.prepare(`
    SELECT *
    FROM transactions
    WHERE status = 'failed' AND retry_count < ?
    ORDER BY CASE WHEN last_retry_time IS NULL THEN 0 ELSE 1 END, last_retry_time ASC, id ASC
    LIMIT ?
  `);
  return stmt.all(MAX_RETRY_COUNT, limit);
}

/**
 * Get transaction metrics: total count and status breakdown.
 * Encapsulates the SQL query for gathering quick DB health metrics.
 *
 * @returns {{ total: number, confirmed: number, failed: number, pending: number, lastActivity: string|null }}
 */
export function getTransactionMetrics() {
  const stmt = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'confirmed' THEN 1 ELSE 0 END) AS confirmed,
      SUM(CASE WHEN status = 'failed'    THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN status = 'pending'   THEN 1 ELSE 0 END) AS pending,
      MAX(timestamp) AS lastActivity
    FROM transactions
  `);

  const row = stmt.get();
  return {
    total: row.total ?? 0,
    confirmed: row.confirmed ?? 0,
    failed: row.failed ?? 0,
    pending: row.pending ?? 0,
    lastActivity: row.lastActivity ?? null,
  };
}
