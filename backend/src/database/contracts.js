import { db } from "./core.js";
import { ROYALTY_TYPES } from "../constants.js";

// Build the CHECK constraint from the single authoritative ROYALTY_TYPES list
// so the DB constraint and the application-layer validation can never drift.
const royaltyTypeCheck = ROYALTY_TYPES.map((t) => `'${t}'`).join(",");

// Ensure the contracts table exists.  Called once during the migration chain
// and also at module import time so tests that bypass initializeDatabase()
// still find the table.
db.exec(`
  CREATE TABLE IF NOT EXISTS contracts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    royaltyType TEXT NOT NULL CHECK(royaltyType IN (${royaltyTypeCheck})),
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

/**
 * Insert a new contract record.
 * @param {{ name: string, royaltyType: string }} data
 * @returns {{ id: number, name: string, royaltyType: string, createdAt: string, updatedAt: string }}
 */
export function createContract({ name, royaltyType }) {
  const stmt = db.prepare(
    "INSERT INTO contracts (name, royaltyType) VALUES (?, ?)"
  );
  const result = stmt.run(name, royaltyType);
  return getContractById(result.lastInsertRowid);
}

/**
 * Fetch a single contract by its integer primary key.
 * @param {number} id
 * @returns {object|undefined}
 */
export function getContractById(id) {
  return db.prepare("SELECT * FROM contracts WHERE id = ?").get(id);
}

/**
 * Update the royaltyType of an existing contract.
 * Returns null when no row matched id.
 * @param {number} id
 * @param {string} royaltyType
 * @returns {object|null}
 */
export function updateContractRoyaltyType(id, royaltyType) {
  const stmt = db.prepare(
    "UPDATE contracts SET royaltyType = ?, updatedAt = CURRENT_TIMESTAMP WHERE id = ?"
  );
  const result = stmt.run(royaltyType, id);
  if (result.changes === 0) return null;
  return getContractById(id);
}
