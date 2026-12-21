/**
 * Tests for updateTransactionStatus's fee rollback (#1573).
 *
 * recordTransactionFee is called eagerly at XDR-build time with only an
 * *estimated* fee, before anything is signed or submitted, so a
 * transaction that later fails (or never confirms) must not keep that fee
 * record. These tests mock ./core.js's db directly (same approach as
 * disputes.update-status.test.js) so they exercise updateTransactionStatus's
 * real transaction/rollback logic without needing the real SQLite binding.
 */
import { jest, describe, test, expect, beforeEach } from "@jest/globals";

const transactionsTable = new Map();
const feesTable = new Map();

const mockCountWrite = jest.fn();
const mockRecordAuditEvent = jest.fn();
const mockRecordCollaboratorPayout = jest.fn();

await jest.unstable_mockModule("../src/database/core.js", () => ({
  db: {
    transaction: (fn) => (...args) => fn(...args),
    prepare: (sql) => {
      const normalized = sql.replace(/\s+/g, " ").trim().toLowerCase();

      if (normalized.startsWith("update transactions set status = ?, blocktime = ?, errormessage = ? where txhash = ?")) {
        return {
          run: (status, blockTime, errorMessage, txHash) => {
            const row = [...transactionsTable.values()].find((t) => t.txHash === txHash);
            if (!row) return { changes: 0 };
            Object.assign(row, { status, blockTime, errorMessage });
            return { changes: 1 };
          },
        };
      }

      if (normalized === "select id from transactions where txhash = ?") {
        return {
          get: (txHash) => {
            const row = [...transactionsTable.values()].find((t) => t.txHash === txHash);
            return row ? { id: row.id } : undefined;
          },
        };
      }

      if (normalized === "delete from transaction_fees where transactionid = ?") {
        return {
          run: (transactionId) => {
            const existed = feesTable.delete(transactionId);
            return { changes: existed ? 1 : 0 };
          },
        };
      }

      throw new Error(`Unmocked SQL in test: ${sql}`);
    },
  },
  countWrite: mockCountWrite,
}));

await jest.unstable_mockModule("../src/metrics.js", () => ({
  recordCollaboratorPayout: mockRecordCollaboratorPayout,
}));

await jest.unstable_mockModule("../src/services/audit-trail.js", () => ({
  recordAuditEvent: mockRecordAuditEvent,
}));

const { updateTransactionStatus } = await import("../src/database/transactions.js");

function seedTransaction(id, txHash, overrides = {}) {
  transactionsTable.set(id, { id, txHash, status: "pending", blockTime: null, errorMessage: null, ...overrides });
}

function seedFee(transactionId) {
  feesTable.set(transactionId, { transactionId, feeStroops: "34567" });
}

describe("updateTransactionStatus fee rollback (#1573)", () => {
  beforeEach(() => {
    transactionsTable.clear();
    feesTable.clear();
    mockCountWrite.mockClear();
    mockRecordAuditEvent.mockClear();
  });

  test("confirmed status leaves the previously-recorded fee in place", () => {
    seedTransaction(1, "a".repeat(64));
    seedFee(1);

    updateTransactionStatus("a".repeat(64), "confirmed", "2026-01-01T00:00:00Z", null);

    expect(feesTable.has(1)).toBe(true);
    expect(transactionsTable.get(1).status).toBe("confirmed");
  });

  test("failed status rolls back the fee recorded at build time", () => {
    seedTransaction(2, "b".repeat(64));
    seedFee(2);

    updateTransactionStatus("b".repeat(64), "failed", null, "insufficient balance");

    expect(feesTable.has(2)).toBe(false);
    expect(transactionsTable.get(2).status).toBe("failed");
  });

  test("failing with no fee ever recorded is a safe no-op rollback", () => {
    seedTransaction(3, "c".repeat(64));

    expect(() => updateTransactionStatus("c".repeat(64), "failed")).not.toThrow();
    expect(feesTable.has(3)).toBe(false);
  });

  test("a status of anything other than confirmed also rolls back the fee", () => {
    seedTransaction(4, "d".repeat(64));
    seedFee(4);

    updateTransactionStatus("d".repeat(64), "pending");

    expect(feesTable.has(4)).toBe(false);
  });
});
