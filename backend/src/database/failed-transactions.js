import { db, countWrite } from "./core.js";

export function createFailedTransaction({
  operationType,
  walletAddress = null,
  contractId = null,
  payload = {},
  errorMessage = null,
  attempts = 1,
}) {
  const result = db
    .prepare(`
      INSERT INTO failed_transactions (operationType, walletAddress, contractId, payload, errorMessage, attempts)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    .run(operationType, walletAddress, contractId, JSON.stringify(payload ?? {}), errorMessage, attempts);
  countWrite();
  return result.lastInsertRowid;
}

export function getFailedTransaction(id) {
  const row = db.prepare("SELECT * FROM failed_transactions WHERE id = ?").get(id);
  return row ? { ...row, payload: JSON.parse(row.payload || "{}") } : null;
}

export function listFailedTransactions({ status = "failed", limit = 50 } = {}) {
  return db
    .prepare("SELECT * FROM failed_transactions WHERE status = ? ORDER BY createdAt DESC LIMIT ?")
    .all(status, limit)
    .map((row) => ({ ...row, payload: JSON.parse(row.payload || "{}") }));
}

export function updateFailedTransaction(id, { status, attempts, errorMessage }) {
  db.prepare(`
    UPDATE failed_transactions
    SET status = COALESCE(?, status),
        attempts = COALESCE(?, attempts),
        errorMessage = COALESCE(?, errorMessage),
        updatedAt = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(status ?? null, attempts ?? null, errorMessage ?? null, id);
  countWrite();
}
