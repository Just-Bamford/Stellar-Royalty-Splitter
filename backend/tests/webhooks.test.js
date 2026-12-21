import { jest, describe, test, expect, beforeEach } from "@jest/globals";
import request from "supertest";

const registerWebhook = jest.fn(() => 1);
const listWebhooks = jest.fn(() => []);
const deleteWebhook = jest.fn(() => true);
const recordTransaction = jest.fn(() => 99);
const getSecondarySales = jest.fn(() => []);
const markSalesDistributed = jest.fn();
const addAuditLog = jest.fn();

await jest.unstable_mockModule("../src/database/webhooks.js", () => ({
  registerWebhook,
  listWebhooks,
  deleteWebhook,
  // Extended surface used by the advanced webhook system (#1059). The
  // legacy routes under test never call these, but the module graph
  // (routes/webhooks.js -> services/webhook-manager.js) imports them.
  getWebhookById: jest.fn(() => null),
  listWebhooksForEvent: jest.fn(() => []),
  updateWebhookEvents: jest.fn(() => false),
  rotateWebhookSecret: jest.fn(() => false),
  updateWebhookRetryState: jest.fn(() => false),
  updateWebhookRetryStateWithPayload: jest.fn(() => false),
  getWebhooksDueForRetry: jest.fn(() => []),
  resetWebhookRetryCount: jest.fn(() => false),
  moveToDlq: jest.fn(() => null),
  serializeEvents: jest.fn(() => null),
  parseEvents: jest.fn(() => null),
  recordDelivery: jest.fn(() => null),
  updateDelivery: jest.fn(() => false),
  listDeliveries: jest.fn(() => []),
  countDeliveries: jest.fn(() => 0),
  getDeliveryStats: jest.fn(() => ({ total: 0, delivered: 0, failed: 0, pending: 0, exhausted: 0 })),
}));

await jest.unstable_mockModule("../src/database/index.js", () => ({
  initializeDatabase: jest.fn(),
  getMigrationVersion: jest.fn(() => 3),
  getTransactionHistory: jest.fn(() => []),
  getTransactionCount: jest.fn(() => 0),
  getTransactionHistoryCursor: jest.fn(() => null),
  getTransactionDetails: jest.fn(() => null),
  getTransactionById: jest.fn(() => null),
  getAuditLog: jest.fn(() => []),
  countAuditLog: jest.fn(() => 0),
  updateTransactionStatus: jest.fn(),
  updateTransactionHash: jest.fn(),
  archiveContractEvents: jest.fn(),
  getArchivePolicy: jest.fn(() => null),
  getArchivedEventCount: jest.fn(() => 0),
  getArchivedEvents: jest.fn(() => []),
  updateArchivePolicy: jest.fn(),
  recordTransaction,
  recordSecondarySale: jest.fn(),
  getSecondarySales,
  getSecondaryRoyaltyDistributions: jest.fn(() => []),
  getRoyaltyStatistics: jest.fn(() => ({})),
  markSalesDistributed,
  countSecondarySales: jest.fn(() => 0),
  addAuditLog,
}));

await jest.unstable_mockModule("../src/stellar.js", () => ({
  buildTx: jest.fn(async () => "XDR"),
  addressToScVal: jest.fn((v) => ({ address: v })),
  i128ToScVal: jest.fn((v) => ({ i128: String(v) })),
  u32ToScVal: jest.fn((v) => ({ u32: v })),
  getRoyaltyRateFromContract: jest.fn(async () => 500),
  pollHorizonTransaction: jest.fn(),
  server: { simulateTransaction: jest.fn() },
}));

await jest.unstable_mockModule("../src/websocket.js", () => ({
  broadcastToContract: jest.fn(),
}));

await jest.unstable_mockModule("../src/metrics.js", () => ({
  recordSecondaryRoyaltyAccrued: jest.fn(),
  recordSecondaryRoyaltyDistributed: jest.fn(),
  recordSecondarySaleProcessing: jest.fn(),
  recordDistributionLatency: jest.fn(),
  recordDistributionOutcomeMetric: jest.fn(),
}));

await jest.unstable_mockModule("../src/cache.js", () => ({
  cacheGet: jest.fn(),
  cacheSet: jest.fn(),
  cacheKey: jest.fn((...parts) => parts.join(":")),
  TTL: { contractState: 60_000 },
}));

const { default: webhooksRouter } = await import("../src/routes/webhooks.js");
const { secondaryRoyaltyRouter } = await import("../src/routes/secondary-royalty.js");

import express from "express";

const app = express();
app.use(express.json());
app.use("/api/v1", webhooksRouter);

const secondaryApp = express();
secondaryApp.use(express.json());
secondaryApp.use("/api/secondary-royalty", secondaryRoyaltyRouter);

const CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const WALLET = "GAPTAQKSMN2ILFVHXDE5V274BUPC6QCRMJZYJFNGW7ENT2X3BQOS4M3C";
const SECONDARY_TOKEN = `C${"B".repeat(55)}`;
const PRIMARY_ONLY_TOKEN = `C${"D".repeat(55)}`;

describe("Webhook routes (#295)", () => {
  beforeEach(() => jest.clearAllMocks());

  test("POST /webhooks/:contractId registers an HTTPS URL", async () => {
    registerWebhook.mockReturnValue(42);

    const res = await request(app)
      .post(`/api/v1/webhooks/${CONTRACT}`)
      .send({ url: "https://example.com/hook" });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      success: true,
      webhookId: 42,
      url: "https://example.com/hook",
    });
    expect(registerWebhook).toHaveBeenCalledWith(CONTRACT, "https://example.com/hook");
  });

  test("POST rejects non-HTTPS webhook URLs", async () => {
    const res = await request(app)
      .post(`/api/v1/webhooks/${CONTRACT}`)
      .send({ url: "http://example.com/hook" });

    expect(res.status).toBe(400);
    expect(registerWebhook).not.toHaveBeenCalled();
  });

  test("GET /webhooks/:contractId lists webhooks", async () => {
    listWebhooks.mockReturnValue([
      {
        id: 1,
        contractId: CONTRACT,
        url: "https://example.com/hook",
        enabled: 1,
        createdAt: "2026-05-31T12:00:00.000Z",
      },
    ]);

    const res = await request(app).get(`/api/v1/webhooks/${CONTRACT}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
  });

  test("DELETE /webhooks/:contractId/:webhookId removes a webhook", async () => {
    const res = await request(app).delete(`/api/v1/webhooks/${CONTRACT}/1`);

    expect(res.status).toBe(200);
    expect(deleteWebhook).toHaveBeenCalledWith(CONTRACT, 1);
  });
});

describe("Secondary royalty webhook tokenId (#fix.md)", () => {
  beforeEach(() => jest.clearAllMocks());

  test("secondary distribution transaction records tokenId used for webhook payload", async () => {
    getSecondarySales.mockReturnValue([
      {
        id: 1,
        contractId: CONTRACT,
        saleToken: SECONDARY_TOKEN,
        royaltyAmount: "1000",
      },
    ]);
    recordTransaction.mockReturnValue(77);

    const res = await request(secondaryApp)
      .post("/api/secondary-royalty/distribute")
      .send({
        contractId: CONTRACT,
        walletAddress: WALLET,
        tokenId: SECONDARY_TOKEN,
      });

    expect(res.status).toBe(200);
    expect(getSecondarySales).toHaveBeenCalledWith(
      CONTRACT,
      1000,
      0,
      null,
      true,
      null,
      null,
      SECONDARY_TOKEN
    );
    expect(recordTransaction).toHaveBeenCalledWith(
      CONTRACT,
      "secondary_distribute",
      WALLET,
      expect.objectContaining({
        tokenId: SECONDARY_TOKEN,
        requestedAmount: "1000",
        totalRoyalties: "1000",
        numberOfSales: 1,
      })
    );
    expect(markSalesDistributed).toHaveBeenCalledWith([1]);
  });

  test("primary-only token does not trigger secondary royalty distribution or webhook", async () => {
    getSecondarySales.mockReturnValue([]);

    const res = await request(secondaryApp)
      .post("/api/secondary-royalty/distribute")
      .send({
        contractId: CONTRACT,
        walletAddress: WALLET,
        tokenId: PRIMARY_ONLY_TOKEN,
      });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      error: "No pending secondary royalties to distribute.",
      message: "No pending secondary royalties to distribute.",
    });
    expect(getSecondarySales).toHaveBeenCalledWith(
      CONTRACT,
      1000,
      0,
      null,
      true,
      null,
      null,
      PRIMARY_ONLY_TOKEN
    );
    expect(recordTransaction).not.toHaveBeenCalled();
    expect(markSalesDistributed).not.toHaveBeenCalled();
  });
});
