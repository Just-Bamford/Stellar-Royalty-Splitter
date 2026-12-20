/**
 * Concurrency guarantees for money-moving writes (#1608), run against a real
 * SQLite database (node:sqlite) rather than the better-sqlite3 mock, so the
 * UNIQUE constraints, compare-and-set UPDATEs and IMMEDIATE transactions are
 * actually exercised.
 */
import { jest, describe, test, expect, beforeEach, afterAll } from "@jest/globals";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { hasNodeSqlite, openTestDb, createCoreSchema } from "./helpers/sqlite-test-db.js";

const describeIfSqlite = hasNodeSqlite ? describe : describe.skip;

// A file-backed database so a second connection can act as "another
// request/process" writing at the same time.
const dir = mkdtempSync(path.join(tmpdir(), "srs-concurrency-"));
const dbFile = path.join(dir, "test.db");
const db = hasNodeSqlite ? openTestDb(dbFile) : null;
const otherConnection = hasNodeSqlite ? openTestDb(dbFile) : null;

const recordAuditEvent = jest.fn();
const recordCollaboratorPayout = jest.fn();

await jest.unstable_mockModule("../src/database/core.js", () => ({
  db,
  countWrite: jest.fn(),
}));
await jest.unstable_mockModule("../src/services/audit-trail.js", () => ({ recordAuditEvent }));
await jest.unstable_mockModule("../src/metrics.js", () => ({ recordCollaboratorPayout }));
await jest.unstable_mockModule("../src/crypto/encryption.js", () => ({ decryptField: (v) => v }));
await jest.unstable_mockModule("../src/database/reputation.js", () => ({
  updateReputationAfterPayout: jest.fn(),
}));
await jest.unstable_mockModule("../src/logger.js", () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const {
  addDistributionPayout,
  updateTransactionHash,
  updateTransactionStatus,
  allowedPreviousStatuses,
} = await import("../src/database/transactions.js");
const { releaseVestedTokens, VestingReleaseError } = await import("../src/database/vesting.js");
const { claimScheduleRun } = await import("../src/database/payment-schedules.js");

/** Fires `count` calls "at once": all are queued before any runs. */
async function concurrently(count, fn) {
  const settled = await Promise.allSettled(
    Array.from({ length: count }, (_, i) => Promise.resolve().then(() => fn(i)))
  );
  return settled;
}

function resetSchema() {
  db.exec(`
    DROP VIEW IF EXISTS distribution_payouts;
    DROP TABLE IF EXISTS distribution_payouts_encrypted;
    DROP TABLE IF EXISTS vesting_releases;
    DROP TABLE IF EXISTS vesting_schedules;
    DROP TABLE IF EXISTS payment_schedules;
    DROP TABLE IF EXISTS transactions;
  `);
  createCoreSchema(db);
  db.exec(`
    CREATE UNIQUE INDEX uq_distribution_payouts_tx_collab
      ON distribution_payouts_encrypted(transactionId, collaboratorAddress);
  `);
}

function insertTransaction({ txHash = null, status = "pending" } = {}) {
  return db
    .prepare(
      `INSERT INTO transactions (txHash, contractId, type, initiatorAddress, status)
       VALUES (?, 'C1', 'distribute', 'GINIT', ?)`
    )
    .run(txHash, status).lastInsertRowid;
}

afterAll(() => {
  db?.close();
  otherConnection?.close();
  rmSync(dir, { recursive: true, force: true });
});

describeIfSqlite("payout deduplication (double-spend)", () => {
  beforeEach(() => {
    resetSchema();
    jest.clearAllMocks();
  });

  test("100 simultaneous payouts for the same transaction + recipient record one row", async () => {
    const txId = insertTransaction();
    const results = await concurrently(100, () => addDistributionPayout(txId, "C1", "GCOLLAB", "500"));

    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    expect(results.filter((r) => r.value.inserted)).toHaveLength(1);
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM distribution_payouts_encrypted WHERE transactionId = ?").get(txId).n
    ).toBe(1);
    // Side effects (metrics, audit) fire once, not once per request.
    expect(recordCollaboratorPayout).toHaveBeenCalledTimes(1);
    expect(recordAuditEvent).toHaveBeenCalledTimes(1);
  });

  test("duplicates report the id of the payout that was recorded", () => {
    const txId = insertTransaction();
    const first = addDistributionPayout(txId, "C1", "GCOLLAB", "500");
    const again = addDistributionPayout(txId, "C1", "GCOLLAB", "500");
    expect(first).toEqual({ inserted: true, id: expect.any(Number) });
    expect(again).toEqual({ inserted: false, id: first.id });
  });

  test("different recipients of one transaction are all recorded", async () => {
    const txId = insertTransaction();
    await concurrently(10, (i) => addDistributionPayout(txId, "C1", `GCOLLAB${i}`, "10"));
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM distribution_payouts_encrypted WHERE transactionId = ?").get(txId).n
    ).toBe(10);
  });

  test("the UNIQUE index rejects a duplicate written by another connection", () => {
    const txId = insertTransaction();
    addDistributionPayout(txId, "C1", "GCOLLAB", "500");
    expect(() =>
      otherConnection
        .prepare(
          `INSERT INTO distribution_payouts_encrypted (transactionId, contractId, collaboratorAddress, amountReceived)
           VALUES (?, 'C1', 'GCOLLAB', '500')`
        )
        .run(txId)
    ).toThrow(/UNIQUE constraint failed/);
  });
});

describeIfSqlite("atomic transaction status transitions", () => {
  beforeEach(() => {
    resetSchema();
    jest.clearAllMocks();
  });

  test("exactly one of 100 concurrent confirmations wins", async () => {
    insertTransaction({ txHash: "a".repeat(64) });
    const results = await concurrently(100, (i) =>
      updateTransactionStatus("a".repeat(64), i % 2 ? "confirmed" : "failed", null, null, {
        expectedStatus: "pending",
      })
    );
    expect(results.filter((r) => r.value === true)).toHaveLength(1);
    expect(recordAuditEvent).toHaveBeenCalledTimes(1);
  });

  test("a settled transaction cannot be overwritten", () => {
    insertTransaction({ txHash: "b".repeat(64), status: "confirmed" });
    expect(updateTransactionStatus("b".repeat(64), "failed")).toBe(false);
    expect(updateTransactionStatus("b".repeat(64), "pending")).toBe(false);
    expect(db.prepare("SELECT status FROM transactions").get().status).toBe("confirmed");
  });

  test("a status change committed by another connection is respected", () => {
    insertTransaction({ txHash: "c".repeat(64) });
    otherConnection.prepare("UPDATE transactions SET status = 'confirmed' WHERE txHash = ?").run("c".repeat(64));
    expect(
      updateTransactionStatus("c".repeat(64), "failed", null, "late", { expectedStatus: "pending" })
    ).toBe(false);
  });

  test("failed transactions may be retried (failed -> pending)", () => {
    insertTransaction({ txHash: "d".repeat(64), status: "failed" });
    expect(allowedPreviousStatuses("pending")).toEqual(["failed"]);
    expect(updateTransactionStatus("d".repeat(64), "pending")).toBe(true);
  });

  test("blockTime is stored as ISO 8601 UTC", () => {
    insertTransaction({ txHash: "e".repeat(64) });
    updateTransactionStatus("e".repeat(64), "confirmed", "2024-03-10 08:30:00");
    expect(db.prepare("SELECT blockTime FROM transactions").get().blockTime).toBe("2024-03-10T08:30:00.000Z");
  });

  test("only one of two concurrent requests can link a hash to a pending transaction", async () => {
    const txId = insertTransaction();
    const results = await concurrently(2, (i) => updateTransactionHash(txId, String(i).repeat(64)));
    expect(results.filter((r) => r.value === true)).toHaveLength(1);
    // Re-linking the same hash is idempotent; a different one is refused.
    const linked = db.prepare("SELECT txHash FROM transactions WHERE id = ?").get(txId).txHash;
    expect(updateTransactionHash(txId, linked)).toBe(true);
    expect(updateTransactionHash(txId, "f".repeat(64))).toBe(false);
  });

  test("a hash already used by another transaction is refused, not thrown", () => {
    insertTransaction({ txHash: "9".repeat(64) });
    const second = insertTransaction();
    expect(updateTransactionHash(second, "9".repeat(64))).toBe(false);
  });
});

describeIfSqlite("vesting releases", () => {
  const startTime = "2024-01-01T00:00:00.000Z";
  const fullyVested = "2025-06-01T00:00:00.000Z";

  beforeEach(() => {
    resetSchema();
    db.prepare(
      `INSERT INTO vesting_schedules
        (contractId, beneficiary, totalAmount, tokenAddress, startTime, cliffDuration, vestingDuration, createdBy, createdAt)
       VALUES ('C1', 'GBEN', '1000', 'GTOKEN', ?, 0, 31536000, 'GADMIN', ?)`
    ).run(startTime, startTime);
  });

  test("100 concurrent releases of everything release it once", async () => {
    const results = await concurrently(100, (i) => releaseVestedTokens(1, "1000", `tx-${i}`, fullyVested));
    const ok = results.filter((r) => r.status === "fulfilled");
    expect(ok).toHaveLength(1);
    expect(
      results
        .filter((r) => r.status === "rejected")
        .every((r) => r.reason instanceof VestingReleaseError && r.reason.code === "insufficient_vested")
    ).toBe(true);
    expect(db.prepare("SELECT releasedAmount FROM vesting_schedules WHERE id = 1").get().releasedAmount).toBe("1000");
    expect(db.prepare("SELECT COUNT(*) AS n FROM vesting_releases").get().n).toBe(1);
  });

  test("concurrent partial releases never exceed the vested amount", async () => {
    await concurrently(50, (i) => releaseVestedTokens(1, "30", `tx-${i}`, fullyVested));
    const released = BigInt(db.prepare("SELECT releasedAmount FROM vesting_schedules WHERE id = 1").get().releasedAmount);
    const rows = db.prepare("SELECT amount FROM vesting_releases").all();
    expect(released).toBe(990n); // 33 x 30; the 34th would exceed 1000
    expect(rows.reduce((sum, row) => sum + BigInt(row.amount), 0n)).toBe(released);
  });

  test("the same txHash cannot be released twice", () => {
    releaseVestedTokens(1, "100", "tx-same", fullyVested);
    expect(() => releaseVestedTokens(1, "100", "tx-same", fullyVested)).toThrow(
      expect.objectContaining({ code: "duplicate_release" })
    );
  });

  test("a cancelled schedule cannot release", () => {
    db.prepare("UPDATE vesting_schedules SET status = 'cancelled' WHERE id = 1").run();
    expect(() => releaseVestedTokens(1, "1", "tx-x", fullyVested)).toThrow(
      expect.objectContaining({ code: "schedule_inactive" })
    );
  });

  test("a failed release leaves no partial writes", () => {
    expect(() => releaseVestedTokens(1, "5000", "tx-big", fullyVested)).toThrow(VestingReleaseError);
    expect(db.prepare("SELECT releasedAmount FROM vesting_schedules").get().releasedAmount).toBe("0");
    expect(db.prepare("SELECT COUNT(*) AS n FROM vesting_releases").get().n).toBe(0);
  });

  test("releasedAt is recorded in UTC", () => {
    const result = releaseVestedTokens(1, "10", "tx-utc", fullyVested);
    expect(result.releasedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });
});

describeIfSqlite("payment schedule claims", () => {
  beforeEach(() => {
    resetSchema();
    db.prepare(
      `INSERT INTO payment_schedules (name, type, enabled, nextRunAt) VALUES ('s', 'weekly', 1, '2024-01-01T00:00:00.000Z')`
    ).run();
  });

  test("only one of many workers claims a due run", async () => {
    const results = await concurrently(20, () =>
      claimScheduleRun(1, "2024-01-01T00:00:00.000Z", "2024-01-01T00:05:00.000Z")
    );
    expect(results.filter((r) => r.value === true)).toHaveLength(1);
    expect(db.prepare("SELECT nextRunAt FROM payment_schedules").get().nextRunAt).toBe("2024-01-01T00:05:00.000Z");
  });

  test("a disabled schedule cannot be claimed", () => {
    db.prepare("UPDATE payment_schedules SET enabled = 0").run();
    expect(claimScheduleRun(1, "2024-01-01T00:00:00.000Z", "2024-01-01T00:05:00.000Z")).toBe(false);
  });
});
