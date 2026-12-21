/**
 * Database access for account deletion (#1634).
 *
 * Only data scoped to the account is touched. Royalty contracts are on-chain
 * and shared between collaborators, so they are not deleted here; the user's
 * membership is left to the contract owners. Deletion removes the user row,
 * API keys, payment preference and digest subscription, then writes an audit
 * row in the same transaction. The audit row keeps the wallet address and
 * reason, because that record has to outlive the account.
 */

import { db } from "./core.js";

export function getAccountById(userId) {
  return (
    db
      .prepare(
        `SELECT id, walletAddress, role, active, passwordHash
         FROM users WHERE id = ?`
      )
      .get(userId) ?? null
  );
}

export function setAccountPasswordHash(userId, passwordHash) {
  db.prepare(
    `UPDATE users SET passwordHash = ?, updatedAt = CURRENT_TIMESTAMP WHERE id = ?`
  ).run(passwordHash, userId);
}

export function findPendingDeletionRequest(userId) {
  return (
    db
      .prepare(
        `SELECT * FROM account_deletion_requests
         WHERE userId = ? AND status = 'pending'
         ORDER BY id DESC LIMIT 1`
      )
      .get(userId) ?? null
  );
}

export function createDeletionRequest({ userId, walletAddress, reason, requestedAt, expiresAt }) {
  // A new request replaces any earlier pending one, so only one window is live.
  const run = db.transaction(() => {
    db.prepare(
      `UPDATE account_deletion_requests SET status = 'expired'
       WHERE userId = ? AND status = 'pending'`
    ).run(userId);
    const result = db
      .prepare(
        `INSERT INTO account_deletion_requests
           (userId, walletAddress, reason, status, requestedAt, expiresAt)
         VALUES (?, ?, ?, 'pending', ?, ?)`
      )
      .run(userId, walletAddress, reason, requestedAt, expiresAt);
    return result.lastInsertRowid;
  });
  return Number(run());
}

export function markDeletionRequestExpired(requestId) {
  db.prepare(`UPDATE account_deletion_requests SET status = 'expired' WHERE id = ?`).run(requestId);
}

/**
 * Delete the account's data and record the deletion, all in one transaction.
 * Returns the audit entry.
 */
export function deleteAccountData({ requestId, userId, walletAddress, reason, at }) {
  const run = db.transaction(() => {
    db.prepare(`DELETE FROM api_keys WHERE userId = ?`).run(userId);
    if (walletAddress) {
      db.prepare(`DELETE FROM payment_preferences WHERE walletAddress = ?`).run(walletAddress);
      db.prepare(`DELETE FROM email_digest_subscribers WHERE walletAddress = ?`).run(walletAddress);
    }
    db.prepare(`DELETE FROM users WHERE id = ?`).run(userId);
    db.prepare(
      `UPDATE account_deletion_requests
       SET status = 'completed', completedAt = ? WHERE id = ?`
    ).run(at, requestId);
    db.prepare(
      `INSERT INTO account_deletion_audit
         (requestId, userId, walletAddress, reason, action, timestamp, details)
       VALUES (?, ?, ?, ?, 'account_deleted', ?, ?)`
    ).run(
      requestId,
      userId,
      walletAddress ?? null,
      reason ?? null,
      at,
      JSON.stringify({ scope: ["api_keys", "payment_preferences", "email_digest_subscribers", "users"] })
    );
  });
  run();
  return { requestId, userId, walletAddress: walletAddress ?? null, reason: reason ?? null, timestamp: at };
}

export function listDeletionAuditEntries(limit = 100) {
  return db
    .prepare(`SELECT * FROM account_deletion_audit ORDER BY id DESC LIMIT ?`)
    .all(limit);
}

/** Data the account holder can download before deleting. */
export function exportAccountRecords(userId, walletAddress) {
  const account = getAccountById(userId);
  const paymentPreference = walletAddress
    ? db
        .prepare(`SELECT walletAddress, paymentMethod, updatedAt FROM payment_preferences WHERE walletAddress = ?`)
        .get(walletAddress) ?? null
    : null;
  const digest = walletAddress
    ? db
        .prepare(`SELECT walletAddress, email, createdAt FROM email_digest_subscribers WHERE walletAddress = ?`)
        .get(walletAddress) ?? null
    : null;
  return {
    account: account
      ? { id: account.id, walletAddress: account.walletAddress, role: account.role }
      : null,
    paymentPreference,
    emailDigestSubscription: digest,
  };
}
