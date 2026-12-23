export function up(db) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_transactions_contract_status
      ON transactions(contractId, status);
    CREATE INDEX IF NOT EXISTS idx_distribution_payouts_transaction
      ON distribution_payouts(transactionId);
  `);
}

export function down(db) {
  db.exec(`
    DROP INDEX IF EXISTS idx_distribution_payouts_transaction;
    DROP INDEX IF EXISTS idx_transactions_contract_status;
  `);
}
