/**
 * A real SQLite database for tests that need actual constraint and
 * transaction behaviour (#1608). better-sqlite3 is mocked for the suite (it is
 * a native module), so this wraps Node's built-in `node:sqlite` in the small
 * part of the better-sqlite3 API the database modules use: prepare/run/get/
 * all, exec, pragma and transaction() with .immediate().
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require("node:sqlite"));
} catch {
  DatabaseSync = null;
}

/** True when this Node version ships `node:sqlite` (22.5+). */
export const hasNodeSqlite = DatabaseSync !== null;

function wrap(raw) {
  let depth = 0;
  const db = {
    raw,
    open: true,
    exec(sql) {
      raw.exec(sql);
      return db;
    },
    pragma(statement) {
      return raw.prepare(`PRAGMA ${statement}`).all();
    },
    prepare(sql) {
      const statement = raw.prepare(sql);
      return {
        run: (...args) => {
          const result = statement.run(...args);
          return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
        },
        get: (...args) => {
          const row = statement.get(...args);
          return row === undefined || row === null ? undefined : { ...row };
        },
        all: (...args) => statement.all(...args).map((row) => ({ ...row })),
      };
    },
    transaction(fn) {
      const runIn = (mode) => (...args) => {
        if (depth > 0) return fn(...args);
        raw.exec(`BEGIN ${mode}`);
        depth += 1;
        try {
          const result = fn(...args);
          depth -= 1;
          raw.exec("COMMIT");
          return result;
        } catch (err) {
          depth -= 1;
          raw.exec("ROLLBACK");
          throw err;
        }
      };
      const tx = runIn("DEFERRED");
      tx.deferred = runIn("DEFERRED");
      tx.immediate = runIn("IMMEDIATE");
      tx.exclusive = runIn("EXCLUSIVE");
      return tx;
    },
    close() {
      raw.close();
      db.open = false;
    },
  };
  return db;
}

/** Opens a database (":memory:" by default) with a better-sqlite3-like API. */
export function openTestDb(path = ":memory:") {
  if (!hasNodeSqlite) throw new Error("node:sqlite is not available in this Node version");
  const db = wrap(new DatabaseSync(path));
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 2000;");
  db.exec("PRAGMA foreign_keys = ON;");
  return db;
}

/**
 * The tables the concurrency tests exercise, matching production column
 * names. Payout amounts are stored as plain text here; production encrypts
 * them through the same view/trigger shape.
 */
export function createCoreSchema(db) {
  db.exec(`
    CREATE TABLE transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      txHash TEXT UNIQUE,
      contractId TEXT NOT NULL,
      type TEXT NOT NULL,
      initiatorAddress TEXT NOT NULL,
      requestedAmount TEXT,
      tokenId TEXT,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
      blockTime DATETIME,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'confirmed', 'failed')),
      errorMessage TEXT
    );

    CREATE TABLE distribution_payouts_encrypted (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transactionId INTEGER NOT NULL,
      contractId TEXT NOT NULL DEFAULT '',
      collaboratorAddress TEXT NOT NULL,
      amountReceived TEXT NOT NULL,
      amountReceivedHash TEXT,
      FOREIGN KEY(transactionId) REFERENCES transactions(id) ON DELETE CASCADE
    );

    CREATE VIEW distribution_payouts AS
      SELECT id, transactionId, contractId, collaboratorAddress, amountReceived
      FROM distribution_payouts_encrypted;

    CREATE TRIGGER distribution_payouts_insert
    INSTEAD OF INSERT ON distribution_payouts
    BEGIN
      INSERT INTO distribution_payouts_encrypted
        (id, transactionId, contractId, collaboratorAddress, amountReceived)
      VALUES (NEW.id, NEW.transactionId, COALESCE(NEW.contractId, ''), NEW.collaboratorAddress, NEW.amountReceived);
    END;

    CREATE TABLE vesting_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contractId TEXT NOT NULL,
      beneficiary TEXT NOT NULL,
      totalAmount TEXT NOT NULL,
      tokenAddress TEXT NOT NULL,
      startTime DATETIME NOT NULL,
      cliffDuration INTEGER NOT NULL,
      vestingDuration INTEGER NOT NULL,
      releasedAmount TEXT NOT NULL DEFAULT '0',
      status TEXT NOT NULL DEFAULT 'active',
      createdBy TEXT NOT NULL,
      createdAt DATETIME NOT NULL,
      cancelledBy TEXT,
      cancelledAt DATETIME,
      cancellationReason TEXT
    );

    CREATE TABLE vesting_releases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scheduleId INTEGER NOT NULL,
      amount TEXT NOT NULL,
      releasedAt DATETIME NOT NULL,
      txHash TEXT,
      FOREIGN KEY(scheduleId) REFERENCES vesting_schedules(id) ON DELETE CASCADE
    );

    CREATE TABLE payment_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT,
      type TEXT,
      contractId TEXT,
      tokenId TEXT,
      walletAddress TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      lastRunAt DATETIME,
      nextRunAt DATETIME,
      updatedAt DATETIME
    );
  `);
}
