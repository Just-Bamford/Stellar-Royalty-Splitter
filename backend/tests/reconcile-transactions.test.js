import { jest, describe, test, expect, beforeEach } from "@jest/globals";

const mockGetRetryEligibleTransactions = jest.fn();
const mockUpdateTransactionStatus = jest.fn();
const mockMarkTransactionRetryAttempt = jest.fn();

await jest.unstable_mockModule("../src/database/transactions.js", () => ({
  getRetryEligibleTransactions: mockGetRetryEligibleTransactions,
  updateTransactionStatus: mockUpdateTransactionStatus,
  markTransactionRetryAttempt: mockMarkTransactionRetryAttempt,
}));

const mockPollHorizonTransaction = jest.fn();

await jest.unstable_mockModule("../src/stellar.js", () => ({
  pollHorizonTransaction: mockPollHorizonTransaction,
}));

await jest.unstable_mockModule("../src/logger.js", () => ({
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

const { executeTransactionReconciliationRun } = await import(
  "../src/jobs/reconcile-transactions.js"
);

describe("executeTransactionReconciliationRun (#1571)", () => {
  beforeEach(() => {
    mockGetRetryEligibleTransactions.mockReset();
    mockUpdateTransactionStatus.mockReset();
    mockMarkTransactionRetryAttempt.mockReset();
    mockPollHorizonTransaction.mockReset();
  });

  test("returns zero counts when there are no retry-eligible transactions", async () => {
    mockGetRetryEligibleTransactions.mockReturnValue([]);

    const result = await executeTransactionReconciliationRun();

    expect(result).toEqual({ attempted: 0, confirmed: 0, stillFailed: 0, skipped: 0 });
    expect(mockPollHorizonTransaction).not.toHaveBeenCalled();
  });

  test("skips a candidate with no txHash and does not poll or write", async () => {
    mockGetRetryEligibleTransactions.mockReturnValue([{ id: 1, txHash: null, retry_count: 0 }]);

    const result = await executeTransactionReconciliationRun();

    expect(mockPollHorizonTransaction).not.toHaveBeenCalled();
    expect(mockUpdateTransactionStatus).not.toHaveBeenCalled();
    expect(mockMarkTransactionRetryAttempt).not.toHaveBeenCalled();
    expect(result).toEqual({ attempted: 1, confirmed: 0, stillFailed: 0, skipped: 1 });
  });

  test("marks a transaction confirmed when Horizon now reports it landed", async () => {
    mockGetRetryEligibleTransactions.mockReturnValue([
      { id: 2, txHash: "a".repeat(64), retry_count: 1 },
    ]);
    mockPollHorizonTransaction.mockResolvedValue({ status: "confirmed", createdAt: "2026-01-01T00:00:00Z" });

    const now = new Date("2026-01-02T00:00:00.000Z");
    const result = await executeTransactionReconciliationRun(now);

    expect(mockUpdateTransactionStatus).toHaveBeenCalledWith(
      "a".repeat(64),
      "confirmed",
      "2026-01-01T00:00:00Z",
      null
    );
    expect(mockMarkTransactionRetryAttempt).toHaveBeenCalledWith(2, 2, now.toISOString());
    expect(result).toEqual({ attempted: 1, confirmed: 1, stillFailed: 0, skipped: 0 });
  });

  test("bumps retry_count and stays failed when Horizon still reports failure", async () => {
    mockGetRetryEligibleTransactions.mockReturnValue([
      { id: 3, txHash: "b".repeat(64), retry_count: 0 },
    ]);
    mockPollHorizonTransaction.mockResolvedValue({ status: "failed", createdAt: null });

    const now = new Date("2026-01-02T00:00:00.000Z");
    const result = await executeTransactionReconciliationRun(now);

    expect(mockUpdateTransactionStatus).toHaveBeenCalledWith("b".repeat(64), "failed", null, null);
    expect(mockMarkTransactionRetryAttempt).toHaveBeenCalledWith(3, 1, now.toISOString());
    expect(result).toEqual({ attempted: 1, confirmed: 0, stillFailed: 1, skipped: 0 });
  });

  test("a Horizon poll error still bumps retry_count instead of throwing", async () => {
    mockGetRetryEligibleTransactions.mockReturnValue([
      { id: 4, txHash: "c".repeat(64), retry_count: 2 },
    ]);
    mockPollHorizonTransaction.mockRejectedValue(new Error("Horizon returned HTTP 504"));

    const now = new Date("2026-01-02T00:00:00.000Z");
    const result = await executeTransactionReconciliationRun(now);

    expect(mockUpdateTransactionStatus).not.toHaveBeenCalled();
    expect(mockMarkTransactionRetryAttempt).toHaveBeenCalledWith(4, 3, now.toISOString());
    expect(result).toEqual({ attempted: 1, confirmed: 0, stillFailed: 1, skipped: 0 });
  });

  test("processes multiple candidates independently in one run", async () => {
    mockGetRetryEligibleTransactions.mockReturnValue([
      { id: 5, txHash: "d".repeat(64), retry_count: 0 },
      { id: 6, txHash: null, retry_count: 0 },
      { id: 7, txHash: "e".repeat(64), retry_count: 0 },
    ]);
    mockPollHorizonTransaction
      .mockResolvedValueOnce({ status: "confirmed", createdAt: "2026-01-01T00:00:00Z" })
      .mockResolvedValueOnce({ status: "failed", createdAt: null });

    const result = await executeTransactionReconciliationRun();

    expect(result).toEqual({ attempted: 3, confirmed: 1, stillFailed: 1, skipped: 1 });
  });
});
