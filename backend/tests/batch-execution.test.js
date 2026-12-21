import { jest, beforeEach, describe, expect, test } from "@jest/globals";

const retryBuildTx = jest.fn();
const recordBatchItem = jest.fn();
const markBatchCompleted = jest.fn();

await jest.unstable_mockModule("../src/database/schedules.js", () => ({
  createBatchExecution: jest.fn(() => 7),
  markBatchRunning: jest.fn(),
  markBatchCompleted,
  markBatchFailed: jest.fn(),
  recordBatchItem,
}));
await jest.unstable_mockModule("../src/database/index.js", () => ({
  recordTransaction: jest.fn(() => 12),
  addAuditLog: jest.fn(),
}));
await jest.unstable_mockModule("../src/database/core.js", () => ({
  db: { transaction: (callback) => callback },
}));
await jest.unstable_mockModule("../src/stellar.js", () => ({
  retryBuildTx,
  addressToScVal: (value) => value,
}));
await jest.unstable_mockModule("../src/logger.js", () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const { executeBatch } = await import("../src/services/batch-processor.js");
const items = Array.from({ length: 4 }, (_, index) => ({
  contractId: `contract-${index}`,
  walletAddress: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  tokenId: `token-${index}`,
}));

describe("executeBatch item-level failure reporting", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("reports all successes", async () => {
    retryBuildTx.mockResolvedValue("xdr");
    const result = await executeBatch(items);
    expect(result).toMatchObject({ success: true, succeeded: 4, failed: 0, errors: [] });
    expect(result.results.every((item) => item.status === "success")).toBe(true);
  });

  test("continues through mixed outcomes and identifies each failed input", async () => {
    retryBuildTx
      .mockResolvedValueOnce("xdr-0")
      .mockRejectedValueOnce(new Error("RPC timeout"))
      .mockResolvedValueOnce("xdr-2")
      .mockRejectedValueOnce(new Error("invalid token"));

    const result = await executeBatch(items);
    expect(retryBuildTx).toHaveBeenCalledTimes(4);
    expect(result).toMatchObject({ success: true, succeeded: 2, failed: 2 });
    expect(result.errors).toEqual([
      { index: 1, contractId: "contract-1", message: "RPC timeout" },
      { index: 3, contractId: "contract-3", message: "invalid token" },
    ]);
  });

  test("reports 100 percent failures without stopping at the first error", async () => {
    retryBuildTx.mockRejectedValue(new Error("unavailable"));
    const result = await executeBatch(items);
    expect(retryBuildTx).toHaveBeenCalledTimes(4);
    expect(result).toMatchObject({ success: true, succeeded: 0, failed: 4 });
    expect(result.errors).toHaveLength(4);
  });
});
