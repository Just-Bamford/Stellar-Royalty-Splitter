import { jest, describe, test, expect, beforeEach } from "@jest/globals";
import request from "supertest";

const pollHorizonTransaction = jest.fn();

await jest.unstable_mockModule("../src/stellar.js", () => ({
  pollHorizonTransaction,
  server: {},
  networkPassphrase: "Test SDF Network ; September 2015",
}));

const getTransactionDetails = jest.fn();
const getTransactionById = jest.fn();
const updateTransactionHash = jest.fn();
const updateTransactionStatus = jest.fn();

await jest.unstable_mockModule("../src/database/index.js", () => ({
  getTransactionHistory: jest.fn(),
  getTransactionCount: jest.fn(),
  getTransactionHistoryCursor: jest.fn(),
  getTransactionDetails,
  getTransactionById,
  getAuditLog: jest.fn(),
  addAuditLog: jest.fn(),
  countAuditLog: jest.fn(),
  updateTransactionStatus,
  updateTransactionHash,
  archiveContractEvents: jest.fn(),
  getArchivePolicy: jest.fn(),
  getArchivedEventCount: jest.fn(),
  getArchivedEvents: jest.fn(),
  updateArchivePolicy: jest.fn(),
  initializeDatabase: jest.fn(),
  getMigrationVersion: jest.fn(() => 3),
}));

const deliverDistributeWebhooks = jest.fn();

await jest.unstable_mockModule("../src/webhook-delivery.js", () => ({
  deliverDistributeWebhooks,
}));

await jest.unstable_mockModule("../src/cache.js", () => ({
  cacheSet: jest.fn(),
  cacheGet: jest.fn(),
  cacheKey: jest.fn(),
  TTL: { history: 60000 },
}));

const broadcastToContract = jest.fn(() => 0);

await jest.unstable_mockModule("../src/websocket.js", () => ({
  initializeWebSocket: jest.fn(),
  sendNotification: jest.fn(),
  broadcastToContract,
  broadcastFinalityUpdate: jest.fn(),
  broadcastTransactionStatus: jest.fn(),
  broadcastContractEdit: jest.fn(),
  broadcastAuditEvent: jest.fn(),
}));

const { default: historyRouter } = await import("../src/routes/history.js");
const { resetMetrics } = await import("../src/metrics.js");

import express from "express";

const app = express();
app.use(express.json());
app.use("/api/v1", historyRouter);

const TX_HASH = "a".repeat(64);

describe("POST /api/v1/transaction/confirm/:txHash", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetMetrics();
  });

  test("confirms an existing pending transaction after Horizon polling", async () => {
    getTransactionDetails
      .mockReturnValueOnce({
        id: 1,
        txHash: TX_HASH,
        contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        type: "distribute",
        status: "pending",
        payouts: [],
      })
      .mockReturnValueOnce({
        id: 1,
        txHash: TX_HASH,
        contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        type: "distribute",
        status: "confirmed",
        payouts: [],
      });

    pollHorizonTransaction.mockResolvedValue({
      status: "confirmed",
      ledger: 12345,
      createdAt: "2026-05-31T12:00:00.000Z",
    });

    const res = await request(app)
      .post(`/api/v1/transaction/confirm/${TX_HASH}`)
      .send({ blockTime: "2026-05-31T12:00:00.000Z" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      status: "confirmed",
      ledger: 12345,
    });
    expect(updateTransactionStatus).toHaveBeenCalledWith(
      TX_HASH,
      "confirmed",
      "2026-05-31T12:00:00.000Z",
      null,
      { expectedStatus: "pending" }
    );
    expect(deliverDistributeWebhooks).toHaveBeenCalled();
    // #1125: completion is announced only once the chain confirms it.
    expect(broadcastToContract).toHaveBeenCalledWith(
      "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      expect.objectContaining({
        type: "distribution_completed",
        transactionId: 1,
        txHash: TX_HASH,
        ledger: 12345,
      }),
    );
  });

  test("does not broadcast distribution_completed when the transaction failed on-chain", async () => {
    const pending = {
      id: 2,
      txHash: TX_HASH,
      contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      type: "distribute",
      status: "pending",
      payouts: [],
    };
    getTransactionDetails
      .mockReturnValueOnce(pending)
      .mockReturnValueOnce({ ...pending, status: "failed" });
    pollHorizonTransaction.mockResolvedValue({ status: "failed", ledger: 12346 });

    const res = await request(app).post(`/api/v1/transaction/confirm/${TX_HASH}`).send({});

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("failed");
    expect(broadcastToContract).not.toHaveBeenCalled();
    expect(deliverDistributeWebhooks).not.toHaveBeenCalled();
  });

  test("links transactionId to txHash when row has no hash yet", async () => {
    getTransactionDetails
      .mockReturnValueOnce(null)
      .mockReturnValueOnce({
        id: 7,
        txHash: TX_HASH,
        contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        type: "distribute",
        status: "pending",
        payouts: [],
      })
      .mockReturnValueOnce({
        id: 7,
        txHash: TX_HASH,
        contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        type: "distribute",
        status: "confirmed",
        payouts: [],
      });

    getTransactionById.mockReturnValue({
      id: 7,
      status: "pending",
      txHash: null,
    });

    pollHorizonTransaction.mockResolvedValue({
      status: "confirmed",
      ledger: 99,
      createdAt: "2026-05-31T12:00:00.000Z",
    });

    const res = await request(app)
      .post(`/api/v1/transaction/confirm/${TX_HASH}`)
      .send({ transactionId: 7 });

    expect(res.status).toBe(200);
    expect(updateTransactionHash).toHaveBeenCalledWith(7, TX_HASH);
  });

  // #1608: two confirmations of the same hash race past the "pending" check
  // while Horizon is polled. Only the one whose atomic UPDATE wins notifies.
  test("409 and no webhooks when a concurrent confirmation already settled it", async () => {
    const pending = {
      id: 3,
      txHash: TX_HASH,
      contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      type: "distribute",
      status: "pending",
      payouts: [],
    };
    getTransactionDetails
      .mockReturnValueOnce(pending)
      .mockReturnValueOnce({ ...pending, status: "confirmed" });
    pollHorizonTransaction.mockResolvedValue({ status: "confirmed", ledger: 1 });
    updateTransactionStatus.mockReturnValueOnce(false);

    const res = await request(app).post(`/api/v1/transaction/confirm/${TX_HASH}`).send({});

    expect(res.status).toBe(409);
    expect(res.body.message ?? res.body.error).toMatch(/already confirmed/);
    expect(deliverDistributeWebhooks).not.toHaveBeenCalled();
    expect(broadcastToContract).not.toHaveBeenCalled();
  });

  test("409 when a concurrent request linked the transaction to another hash", async () => {
    getTransactionDetails.mockReturnValueOnce(null);
    getTransactionById.mockReturnValue({ id: 8, status: "pending", txHash: null });
    updateTransactionHash.mockReturnValueOnce(false);

    const res = await request(app)
      .post(`/api/v1/transaction/confirm/${TX_HASH}`)
      .send({ transactionId: 8 });

    expect(res.status).toBe(409);
    expect(pollHorizonTransaction).not.toHaveBeenCalled();
  });

  test("400 for invalid hash format", async () => {
    const res = await request(app).post("/api/v1/transaction/confirm/not-a-hash").send({});

    expect(res.status).toBe(400);
  });

  test("504 when Horizon polling times out", async () => {
    getTransactionDetails.mockReturnValue({
      id: 1,
      txHash: TX_HASH,
      status: "pending",
      type: "initialize",
    });

    pollHorizonTransaction.mockRejectedValue({
      status: 504,
      message: "Transaction not confirmed within 60000ms",
    });

    const res = await request(app).post(`/api/v1/transaction/confirm/${TX_HASH}`).send({});

    expect(res.status).toBe(504);
  });
});
