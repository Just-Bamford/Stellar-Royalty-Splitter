/**
 * Query performance regression tests — #1669.
 *
 * Honest scope: this suite does NOT fake a p95 benchmark. It verifies the
 * concrete, checkable claims behind the issue:
 *
 *  1. No N+1 in the QuickBooks distribution sync: the batched helpers issue
 *     exactly ONE query regardless of how many ids are requested (counted
 *     via db.prepare), group/order results correctly, and the route uses
 *     them instead of mapping a single-row helper over the id list.
 *  2. No SELECT * in the batched hot paths (services/query-optimizer.js).
 *  3. Indexes for the frequently queried dispute/transaction columns exist
 *     in the migration DDL and are actually chosen by SQLite — verified
 *     with EXPLAIN QUERY PLAN against a real in-memory SQLite database
 *     (node:sqlite, Node >= 22.5; skipped where unavailable, e.g. Node 20
 *     CI) seeded with enough rows for the planner to prefer the index.
 *
 * Response-time p95 is covered by `npm run bench:ci`, not by timing
 * assertions here (which would be flaky and meaningless on a mock DB).
 */

import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import path from "path";

import { db } from "../src/database/core.js";
import {
  getDistributionPayoutsForTransactions,
  getDistributionTransactionsByIds,
} from "../src/database/accounting-sync.js";

const backendRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const readSrc = (rel) => readFileSync(path.join(backendRoot, rel), "utf8");

// ── 1. Batched helpers: one query, correct grouping/order ───────────────────

describe("batched distribution queries issue a single query (#1669)", () => {
  const originalPrepare = db.prepare;
  let preparedSql;

  beforeEach(() => {
    preparedSql = [];
  });

  afterEach(() => {
    db.prepare = originalPrepare;
  });

  function stubPrepare(rowsForSql) {
    db.prepare = (sql) => {
      preparedSql.push(sql);
      return {
        all: (...params) => rowsForSql(sql, params),
        get: () => undefined,
        run: () => ({ changes: 1, lastInsertRowid: 1 }),
      };
    };
  }

  const selectQueries = () =>
    preparedSql.filter((sql) => /^\s*SELECT/i.test(sql));

  it("getDistributionPayoutsForTransactions: 1 query for many ids, grouped, empties present", () => {
    stubPrepare(() => [
      { transactionId: 3, collaboratorAddress: "GA", amountReceived: "10" },
      { transactionId: 3, collaboratorAddress: "GB", amountReceived: "20" },
      { transactionId: 7, collaboratorAddress: "GC", amountReceived: "30" },
    ]);

    const result = getDistributionPayoutsForTransactions([3, 7, 9, 3]);

    expect(selectQueries()).toHaveLength(1);
    expect(selectQueries()[0]).toMatch(/transactionId IN \(\?, \?, \?\)/);
    expect(selectQueries()[0]).not.toMatch(/SELECT \*/);
    expect(result.get(3)).toEqual([
      { collaboratorAddress: "GA", amountReceived: "10" },
      { collaboratorAddress: "GB", amountReceived: "20" },
    ]);
    expect(result.get(7)).toEqual([
      { collaboratorAddress: "GC", amountReceived: "30" },
    ]);
    expect(result.get(9)).toEqual([]);
  });

  it("getDistributionTransactionsByIds: 1 query, input order kept, missing ids omitted", () => {
    stubPrepare(() => [
      { id: 7, contractId: "C7", payoutCount: 1, totalPayout: 30 },
      { id: 3, contractId: "C3", payoutCount: 2, totalPayout: 30 },
    ]);

    const result = getDistributionTransactionsByIds([3, 404, 7]);

    expect(selectQueries()).toHaveLength(1);
    expect(selectQueries()[0]).toMatch(/t\.id IN \(\?, \?, \?\)/);
    expect(selectQueries()[0]).not.toMatch(/SELECT \*/);
    expect(result.map((row) => row.id)).toEqual([3, 7]);
  });

  it("empty / invalid input issues no query at all", () => {
    stubPrepare(() => {
      throw new Error("must not query");
    });

    expect(getDistributionPayoutsForTransactions([]).size).toBe(0);
    expect(getDistributionPayoutsForTransactions([null, "x"]).size).toBe(0);
    expect(getDistributionTransactionsByIds([])).toEqual([]);
    expect(selectQueries()).toHaveLength(0);
  });

  it("QuickBooks sync route uses the batched helpers, not per-id lookups", () => {
    const route = readSrc("src/routes/accounting/quickbooks.js");
    expect(route).toContain("getDistributionTransactionsByIds(transactionIds)");
    expect(route).toContain("getDistributionPayoutsForTransactions(");
    expect(route).not.toMatch(/\.map\(\(id\) => getDistributionTransactionById/);
    expect(route).not.toMatch(/getDistributionPayouts\(distribution\.id\)/);
  });
});

// ── 2. Explicit columns in batched hot paths ────────────────────────────────

describe("no SELECT * in batched hot paths (#1669)", () => {
  it("services/query-optimizer.js selects explicit columns", () => {
    const src = readSrc("src/services/query-optimizer.js");
    expect(src).not.toMatch(/SELECT \*/);
  });
});

// ── 3. Indexes exist in DDL and are used (EXPLAIN QUERY PLAN) ───────────────

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import("node:sqlite"));
} catch {
  DatabaseSync = null;
}

const describeSqlite = DatabaseSync ? describe : describe.skip;

describeSqlite("hot-query indexes are used by SQLite (EXPLAIN QUERY PLAN)", () => {
  const coreSrc = readSrc("src/database/core.js");

  /** Extract the real CREATE INDEX DDL for `name` from the migrations. */
  function indexDdl(name) {
    const match = coreSrc.match(
      new RegExp(`CREATE INDEX IF NOT EXISTS ${name}\\b[\\s\\S]*?;`)
    );
    if (!match) throw new Error(`index ${name} not found in core.js migrations`);
    return match[0];
  }

  function explain(sqlite, sql, ...params) {
    return sqlite
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...params)
      .map((row) => row.detail)
      .join(" | ");
  }

  it("disputes by wallet, newest first: SEARCH via idx_disputes_wallet_created, no sort", () => {
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec(`
      CREATE TABLE disputes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticketId TEXT NOT NULL UNIQUE,
        walletAddress TEXT NOT NULL,
        contractId TEXT,
        category TEXT NOT NULL,
        description TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        adminNote TEXT,
        createdAt DATETIME NOT NULL,
        updatedAt DATETIME NOT NULL
      );
      ${indexDdl("idx_disputes_wallet_created")}
      ${indexDdl("idx_disputes_status_created")}
    `);
    const insert = sqlite.prepare(
      `INSERT INTO disputes (ticketId, walletAddress, category, description, status, createdAt, updatedAt)
       VALUES (?, ?, 'other', 'd', ?, ?, ?)`
    );
    for (let i = 0; i < 2000; i += 1) {
      const ts = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
      insert.run(`DSP-${i}`, `GWALLET${i % 50}`, i % 3 ? "open" : "closed", ts, ts);
    }

    const byWallet = explain(
      sqlite,
      `SELECT id, ticketId, walletAddress, status, createdAt FROM disputes
       WHERE walletAddress = ? ORDER BY createdAt DESC LIMIT ? OFFSET ?`,
      "GWALLET7",
      50,
      0
    );
    expect(byWallet).toContain("SEARCH");
    expect(byWallet).toContain("idx_disputes_wallet_created");
    expect(byWallet).not.toContain("SCAN disputes");
    expect(byWallet).not.toContain("USE TEMP B-TREE FOR ORDER BY");

    const byStatus = explain(
      sqlite,
      `SELECT id, ticketId, walletAddress, status, createdAt FROM disputes
       WHERE status = ? ORDER BY createdAt DESC LIMIT ? OFFSET ?`,
      "open",
      50,
      0
    );
    expect(byStatus).toContain("SEARCH");
    expect(byStatus).toContain("idx_disputes_status_created");
    expect(byStatus).not.toContain("USE TEMP B-TREE FOR ORDER BY");

    sqlite.close();
  });

  it("transactions by contract + status: SEARCH via composite index, no full scan", () => {
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec(`
      CREATE TABLE transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        txHash TEXT UNIQUE,
        contractId TEXT NOT NULL,
        type TEXT NOT NULL,
        initiatorAddress TEXT NOT NULL,
        requestedAmount TEXT,
        timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
        status TEXT NOT NULL DEFAULT 'pending'
      );
      ${indexDdl("idx_transactions_contract_status_time")}
    `);
    const insert = sqlite.prepare(
      `INSERT INTO transactions (txHash, contractId, type, initiatorAddress, timestamp, status)
       VALUES (?, ?, 'distribute', 'GINIT', ?, ?)`
    );
    for (let i = 0; i < 2000; i += 1) {
      const ts = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
      insert.run(`hash${i}`, `CCONTRACT${i % 40}`, ts, i % 2 ? "confirmed" : "pending");
    }

    const plan = explain(
      sqlite,
      `SELECT id, txHash, contractId, status, timestamp FROM transactions
       WHERE contractId = ? AND status = ? ORDER BY timestamp DESC LIMIT ?`,
      "CCONTRACT3",
      "confirmed",
      50
    );
    expect(plan).toContain("SEARCH");
    expect(plan).toContain("idx_transactions_contract_status_time");
    expect(plan).not.toContain("SCAN transactions");

    sqlite.close();
  });
});
