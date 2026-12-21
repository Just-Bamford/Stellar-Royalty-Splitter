/**
 * Unit tests for updateDisputeStatus's atomic resolve behavior (#1569).
 *
 * disputes.js imports a module-level `db` singleton from core.js, and this
 * repo's jest config maps better-sqlite3 to a global no-op mock for every
 * test (see package.json's `jest.moduleNameMapper`), so core.js never opens
 * a real database inside Jest. Rather than relying on that stub (whose
 * generic `prepare()` fallback returns `get: () => undefined` for any SQL it
 * doesn't special-case), this file mocks `./core.js` and `./audit.js`
 * directly with a tiny in-memory fake, so it actually exercises
 * updateDisputeStatus's own logic: the transaction wrapping, the
 * resolvedAt/resolverId set-on-resolve/clear-on-other-transition behavior,
 * and the conditional DisputeResolved audit log call.
 */
import { jest, describe, test, expect, beforeEach } from "@jest/globals";

const disputesTable = new Map();

const mockCountWrite = jest.fn();
const mockAddAuditLog = jest.fn();

function fakeGet(id) {
  const row = disputesTable.get(id);
  return row ? { ...row } : undefined;
}

await jest.unstable_mockModule("../src/database/core.js", () => ({
  db: {
    transaction: (fn) => (...args) => fn(...args),
    prepare: (sql) => {
      const normalized = sql.replace(/\s+/g, " ").trim().toLowerCase();

      if (normalized.startsWith("select * from disputes where id = ?")) {
        return { get: (id) => fakeGet(id) };
      }

      if (normalized.startsWith("update disputes set status = ?, adminnote = ?")) {
        return {
          run: (status, adminNote, resolvedAt, resolverId, updatedAt, id) => {
            const row = disputesTable.get(id);
            if (!row) return { changes: 0 };
            Object.assign(row, { status, adminNote, resolvedAt, resolverId, updatedAt });
            return { changes: 1 };
          },
        };
      }

      if (normalized.startsWith("update disputes set status = ?, resolvedat = ?")) {
        return {
          run: (status, resolvedAt, resolverId, updatedAt, id) => {
            const row = disputesTable.get(id);
            if (!row) return { changes: 0 };
            Object.assign(row, { status, resolvedAt, resolverId, updatedAt });
            return { changes: 1 };
          },
        };
      }

      if (normalized.startsWith("select id, disputeid, author, message, createdat from dispute_comments")) {
        return { all: () => [] };
      }

      throw new Error(`Unmocked SQL in test: ${sql}`);
    },
  },
  countWrite: mockCountWrite,
}));

await jest.unstable_mockModule("../src/database/audit.js", () => ({
  addAuditLog: mockAddAuditLog,
}));

const { updateDisputeStatus } = await import("../src/database/disputes.js");

function seedDispute(id, overrides = {}) {
  disputesTable.set(id, {
    id,
    ticketId: `DSP-${id}`,
    walletAddress: "GWALLET",
    contractId: null,
    category: "other",
    description: "test dispute",
    status: "open",
    adminNote: null,
    resolvedAt: null,
    resolverId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  });
}

describe("updateDisputeStatus (#1569)", () => {
  beforeEach(() => {
    disputesTable.clear();
    mockCountWrite.mockClear();
    mockAddAuditLog.mockClear();
  });

  test("resolving sets status, resolvedAt, and resolverId together", () => {
    seedDispute(1);

    const updated = updateDisputeStatus(1, "resolved", "looks good", "admin-jane");

    expect(updated.status).toBe("resolved");
    expect(updated.resolvedAt).toEqual(expect.any(String));
    expect(updated.resolverId).toBe("admin-jane");
    expect(updated.adminNote).toBe("looks good");
  });

  test("resolving a dispute with a contractId appends a DisputeResolved audit log entry", () => {
    seedDispute(2, { contractId: "CCONTRACT" });

    updateDisputeStatus(2, "resolved", "refunded", "admin-jane");

    expect(mockAddAuditLog).toHaveBeenCalledTimes(1);
    expect(mockAddAuditLog).toHaveBeenCalledWith(
      "CCONTRACT",
      "DisputeResolved",
      "admin-jane",
      expect.objectContaining({ ticketId: "DSP-2", disputeId: 2, adminNote: "refunded" })
    );
  });

  test("resolving a dispute without a contractId does not call addAuditLog", () => {
    seedDispute(3, { contractId: null });

    const updated = updateDisputeStatus(3, "resolved", undefined, "admin-jane");

    expect(updated.status).toBe("resolved");
    expect(mockAddAuditLog).not.toHaveBeenCalled();
  });

  test("reopening a resolved dispute clears resolvedAt and resolverId", () => {
    seedDispute(4, {
      status: "resolved",
      resolvedAt: "2026-01-02T00:00:00.000Z",
      resolverId: "admin-jane",
    });

    const reopened = updateDisputeStatus(4, "open");

    expect(reopened.status).toBe("open");
    expect(reopened.resolvedAt).toBeNull();
    expect(reopened.resolverId).toBeNull();
    expect(mockAddAuditLog).not.toHaveBeenCalled();
  });

  test("updating a non-existent dispute id returns null without writing or logging", () => {
    const result = updateDisputeStatus(999, "resolved");

    expect(result).toBeNull();
    expect(mockCountWrite).not.toHaveBeenCalled();
    expect(mockAddAuditLog).not.toHaveBeenCalled();
  });

  test("a transition that is not a resolve leaves resolvedAt/resolverId null", () => {
    seedDispute(5);

    const updated = updateDisputeStatus(5, "under_review", "looking into it");

    expect(updated.status).toBe("under_review");
    expect(updated.resolvedAt).toBeNull();
    expect(updated.resolverId).toBeNull();
    expect(mockAddAuditLog).not.toHaveBeenCalled();
  });
});
