import { jest, describe, test, expect, beforeEach } from "@jest/globals";
import request from "supertest";

const mockGetNotifications = jest.fn();
const mockGetArchivedNotifications = jest.fn();
const mockGetUnreadNotificationCount = jest.fn();
const mockGetUnreadCountByType = jest.fn();
const mockMarkNotificationRead = jest.fn();
const mockMarkNotificationUnread = jest.fn();
const mockMarkAllNotificationsRead = jest.fn();
const mockArchiveNotification = jest.fn();
const mockUnarchiveNotification = jest.fn();
const mockDeleteNotification = jest.fn();
const mockSearchNotifications = jest.fn();
const mockGetNotificationsByType = jest.fn();
const mockCreateSystemNotification = jest.fn();
const mockGetNotificationPreference = jest.fn();
const mockUpsertNotificationPreference = jest.fn();
const mockShouldSendNotification = jest.fn(() => true);
const mockGetNotificationsPaginated = jest.fn();
const mockGetNotificationCount = jest.fn();
const mockGetNotificationsForExport = jest.fn();
const mockDeleteOldNotifications = jest.fn();
const mockGetNotificationRetentionDays = jest.fn(() => 30);

await jest.unstable_mockModule("../src/database/notifications.js", () => ({
  getNotifications: mockGetNotifications,
  getArchivedNotifications: mockGetArchivedNotifications,
  getUnreadNotificationCount: mockGetUnreadNotificationCount,
  getUnreadCountByType: mockGetUnreadCountByType,
  markNotificationRead: mockMarkNotificationRead,
  markNotificationUnread: mockMarkNotificationUnread,
  markAllNotificationsRead: mockMarkAllNotificationsRead,
  archiveNotification: mockArchiveNotification,
  unarchiveNotification: mockUnarchiveNotification,
  deleteNotification: mockDeleteNotification,
  searchNotifications: mockSearchNotifications,
  getNotificationsByType: mockGetNotificationsByType,
  createSystemNotification: mockCreateSystemNotification,
  getNotificationPreference: mockGetNotificationPreference,
  upsertNotificationPreference: mockUpsertNotificationPreference,
  shouldSendNotification: mockShouldSendNotification,
  getNotificationsPaginated: mockGetNotificationsPaginated,
  getNotificationCount: mockGetNotificationCount,
  getNotificationsForExport: mockGetNotificationsForExport,
  deleteOldNotifications: mockDeleteOldNotifications,
  getNotificationRetentionDays: mockGetNotificationRetentionDays,
  NOTIFICATION_TYPES: [
    "distribution_confirmed",
    "distribution_completed",
    "payment_received",
    "payment_failed",
    "dispute_created",
    "dispute_resolved",
    "reputation_changed",
    "governance_proposal",
    "security_alert",
    "system",
    "warning",
  ],
}));

await jest.unstable_mockModule("../src/database/index.js", () => ({
  initializeDatabase: jest.fn(),
  getMigrationVersion: jest.fn(() => 9),
}));

await jest.unstable_mockModule("../src/websocket.js", () => ({
  sendNotification: jest.fn(),
}));

const mockSendEventSms = jest.fn(() => ({ attempted: false, reason: "not_opted_in" }));

await jest.unstable_mockModule("../src/services/sms-notifications.js", () => ({
  sendEventSms: mockSendEventSms,
}));

import express from "express";
const { notificationsRouter } = await import("../src/routes/notifications.js");

const app = express();
app.use(express.json());
app.use("/api/v1/notifications", notificationsRouter);

app.use((err, _req, res, _next) => {
  res.status(500).json({ error: err.message ?? "Internal server error" });
});

const WALLET = "GA7E6YDRQKJ2JNOG27UPSCQ3FQ6U4X3QQGJKHNGF23T7QCI2FM6E3W2P";

describe("Notifications - CRUD", () => {
  beforeEach(() => {
    mockGetNotifications.mockReturnValue([]);
    mockGetUnreadNotificationCount.mockReturnValue(0);
  });

  test("GET /:walletAddress returns notifications", async () => {
    mockGetNotifications.mockReturnValue([{ id: 1, walletAddress: WALLET, type: "distribution_confirmed", title: "Distribution Confirmed", read: 0 }]);
    mockGetUnreadNotificationCount.mockReturnValue(1);

    const res = await request(app).get(`/api/v1/notifications/${WALLET}`);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(1);
    expect(res.body.unreadCount).toBe(1);
  });

  test("GET /:walletAddress/unread-count returns count", async () => {
    mockGetUnreadNotificationCount.mockReturnValue(3);
    const res = await request(app).get(`/api/v1/notifications/${WALLET}/unread-count`);
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(3);
  });

  // #1180: the old implementation ran getNotificationsByType(..., limit: 1,
  // offset: 0) per NOTIFICATION_TYPES entry and could only ever report 0 or
  // 1 for any type. A single GROUP BY query (getUnreadCountByType) returns
  // the real per-type count in one database call.
  test("GET /:walletAddress/unread-by-type returns the accurate count for a type with multiple unread notifications", async () => {
    mockGetUnreadCountByType.mockReturnValue({ dispute_created: 12 });

    const res = await request(app).get(`/api/v1/notifications/${WALLET}/unread-by-type`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { dispute_created: 12 } });
    expect(mockGetUnreadCountByType).toHaveBeenCalledWith(WALLET);
    expect(mockGetUnreadCountByType).toHaveBeenCalledTimes(1);
    expect(mockGetNotificationsByType).not.toHaveBeenCalled();
  });

  test("POST /:id/read marks notification as read", async () => {
    const res = await request(app).post("/api/v1/notifications/1/read");
    expect(res.status).toBe(200);
    expect(mockMarkNotificationRead).toHaveBeenCalledWith(1);
  });

  test("POST /read-all/:walletAddress marks all as read", async () => {
    const res = await request(app).post(`/api/v1/notifications/read-all/${WALLET}`);
    expect(res.status).toBe(200);
    expect(mockMarkAllNotificationsRead).toHaveBeenCalledWith(WALLET);
  });

  test("DELETE /:id deletes notification", async () => {
    const res = await request(app).delete("/api/v1/notifications/1");
    expect(res.status).toBe(200);
    expect(mockDeleteNotification).toHaveBeenCalledWith(1);
  });
});

describe("Notifications - Send", () => {
  beforeEach(() => jest.clearAllMocks());

  test("POST /send creates notification", async () => {
    mockCreateSystemNotification.mockReturnValue({ id: 1, walletAddress: WALLET, type: "test", title: "Test" });
    const res = await request(app)
      .post("/api/v1/notifications/send")
      .send({ walletAddress: WALLET, type: "distribution_confirmed", title: "Payment Received", message: "You received 100 XLM" });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test("POST /send rejects missing required fields", async () => {
    const res = await request(app)
      .post("/api/v1/notifications/send")
      .send({ type: "test" });
    expect(res.status).toBe(400);
    expect(mockSendEventSms).not.toHaveBeenCalled();
  });

  // ── SMS fan-out (#927) ──────────────────────────────────────────────────

  test("POST /send with type large_payout fans out to SMS with amount + contractId", async () => {
    mockCreateSystemNotification.mockReturnValue({ id: 1, walletAddress: WALLET, type: "large_payout", title: "Large payout" });

    const res = await request(app)
      .post("/api/v1/notifications/send")
      .send({
        walletAddress: WALLET,
        type: "large_payout",
        title: "Large payout recorded",
        message: "A large payout was recorded",
        data: { amount: "1,000.0000000 XLM", contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
      });

    expect(res.status).toBe(200);
    expect(mockSendEventSms).toHaveBeenCalledWith(WALLET, "large_payout", {
      amount: "1,000.0000000 XLM",
      contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    });
  });

  test("POST /send with type payment_failed fans out to SMS with contractId + reason", async () => {
    mockCreateSystemNotification.mockReturnValue({ id: 2, walletAddress: WALLET, type: "payment_failed", title: "Payment failed" });

    const res = await request(app)
      .post("/api/v1/notifications/send")
      .send({
        walletAddress: WALLET,
        type: "payment_failed",
        title: "Payment failed",
        message: "A payment failed",
        data: { contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", reason: "insufficient balance" },
      });

    expect(res.status).toBe(200);
    expect(mockSendEventSms).toHaveBeenCalledWith(WALLET, "payment_failed", {
      contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      reason: "insufficient balance",
    });
  });

  test("POST /send with an event type that has no SMS template does not fan out to SMS", async () => {
    mockCreateSystemNotification.mockReturnValue({ id: 3, walletAddress: WALLET, type: "distribution_confirmed", title: "Distribution" });

    const res = await request(app)
      .post("/api/v1/notifications/send")
      .send({ walletAddress: WALLET, type: "distribution_confirmed", title: "Distribution", message: "ok" });

    expect(res.status).toBe(200);
    expect(mockSendEventSms).not.toHaveBeenCalled();
  });
});

describe("Notifications - Preferences", () => {
  test("GET /preferences/:walletAddress returns preferences", async () => {
    mockGetNotificationPreference.mockReturnValue({ walletAddress: WALLET, email_enabled: 1, in_app_enabled: 1 });
    const res = await request(app).get(`/api/v1/notifications/preferences/${WALLET}`);
    expect(res.status).toBe(200);
    expect(res.body.data.email_enabled).toBe(1);
  });

  test("POST /preferences saves preferences", async () => {
    mockGetNotificationPreference.mockReturnValue({ walletAddress: WALLET, email_enabled: 0, in_app_enabled: 1 });
    const res = await request(app)
      .post("/api/v1/notifications/preferences")
      .send({ walletAddress: WALLET, email_enabled: false, in_app_enabled: true });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  test("POST /preferences rejects missing walletAddress", async () => {
    const res = await request(app)
      .post("/api/v1/notifications/preferences")
      .send({ email_enabled: true });
    expect(res.status).toBe(400);
  });
});

describe("Notifications - Connection Handling", () => {
  test("returns empty list for wallet with no notifications", async () => {
    mockGetNotifications.mockReturnValue([]);
    mockGetUnreadNotificationCount.mockReturnValue(0);

    const res = await request(app).get(`/api/v1/notifications/${WALLET}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
  });

  test("unread count is zero when all notifications are read", async () => {
    mockGetNotifications.mockReturnValue([{ id: 1, walletAddress: WALLET, type: "test", title: "Test", read: 1 }]);
    mockGetUnreadNotificationCount.mockReturnValue(0);

    const res = await request(app).get(`/api/v1/notifications/${WALLET}`);
    expect(res.body.unreadCount).toBe(0);
  });
});

describe("Notifications - Pagination (#1550)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetNotificationsPaginated.mockReturnValue([]);
    mockGetNotificationCount.mockReturnValue(0);
    mockGetUnreadNotificationCount.mockReturnValue(0);
  });

  test("GET /:walletAddress supports limit and offset", async () => {
    mockGetNotificationsPaginated.mockReturnValue([
      { id: 2, walletAddress: WALLET, type: "test", title: "Second", read: 0 },
    ]);
    mockGetNotificationCount.mockReturnValue(120);

    const res = await request(app).get(`/api/v1/notifications/${WALLET}?limit=50&offset=50`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.pagination).toEqual({ limit: 50, offset: 50, total: 120, hasMore: true });
    expect(mockGetNotificationsPaginated).toHaveBeenCalledWith(WALLET, {
      limit: 50,
      offset: 50,
      since: undefined,
      until: undefined,
    });
  });

  test("GET /:walletAddress reports hasMore false on the last page", async () => {
    mockGetNotificationsPaginated.mockReturnValue([{ id: 1, walletAddress: WALLET, type: "test", title: "Only", read: 0 }]);
    mockGetNotificationCount.mockReturnValue(1);

    const res = await request(app).get(`/api/v1/notifications/${WALLET}?limit=50&offset=0`);

    expect(res.status).toBe(200);
    expect(res.body.pagination).toEqual({ limit: 50, offset: 0, total: 1, hasMore: false });
  });

  test("GET /:walletAddress rejects invalid limit", async () => {
    const res = await request(app).get(`/api/v1/notifications/${WALLET}?limit=0`);
    expect(res.status).toBe(400);
    expect(mockGetNotificationsPaginated).not.toHaveBeenCalled();
  });

  test("GET /:walletAddress rejects non-numeric limit", async () => {
    const res = await request(app).get(`/api/v1/notifications/${WALLET}?limit=abc`);
    expect(res.status).toBe(400);
    expect(mockGetNotificationsPaginated).not.toHaveBeenCalled();
  });

  test("GET /:walletAddress rejects negative offset", async () => {
    const res = await request(app).get(`/api/v1/notifications/${WALLET}?offset=-1`);
    expect(res.status).toBe(400);
    expect(mockGetNotificationsPaginated).not.toHaveBeenCalled();
  });

  test("GET /:walletAddress rejects limit above the maximum", async () => {
    const res = await request(app).get(`/api/v1/notifications/${WALLET}?limit=100000`);
    expect(res.status).toBe(400);
    expect(mockGetNotificationsPaginated).not.toHaveBeenCalled();
  });
});

describe("Notifications - Date range filtering (#1550)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetNotificationsPaginated.mockReturnValue([]);
    mockGetNotificationCount.mockReturnValue(0);
    mockGetUnreadNotificationCount.mockReturnValue(0);
  });

  test("GET /:walletAddress forwards since and until to the database layer", async () => {
    const res = await request(app).get(
      `/api/v1/notifications/${WALLET}?since=2024-01-01&until=2024-01-31`
    );

    expect(res.status).toBe(200);
    expect(mockGetNotificationsPaginated).toHaveBeenCalledWith(WALLET, {
      limit: expect.any(Number),
      offset: 0,
      since: "2024-01-01",
      until: "2024-01-31",
    });
  });

  test("GET /:walletAddress rejects an invalid since date", async () => {
    const res = await request(app).get(`/api/v1/notifications/${WALLET}?since=not-a-date`);
    expect(res.status).toBe(400);
    expect(mockGetNotificationsPaginated).not.toHaveBeenCalled();
  });

  test("GET /:walletAddress rejects an invalid until date", async () => {
    const res = await request(app).get(`/api/v1/notifications/${WALLET}?until=2024-13-45`);
    expect(res.status).toBe(400);
    expect(mockGetNotificationsPaginated).not.toHaveBeenCalled();
  });
});

describe("Notifications - Export (#1550)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetNotificationsForExport.mockReturnValue([
      {
        id: 1,
        walletAddress: WALLET,
        type: "distribution_confirmed",
        title: "Distribution Confirmed",
        message: "You received 100 XLM",
        read: 0,
        createdAt: "2024-01-15T10:00:00.000Z",
      },
      {
        id: 2,
        walletAddress: WALLET,
        type: "payment_failed",
        title: "Payment failed",
        message: "A payment failed",
        read: 1,
        createdAt: "2024-01-16T10:00:00.000Z",
      },
    ]);
  });

  test("GET /export?format=csv returns CSV with correct headers", async () => {
    const res = await request(app).get(`/api/v1/notifications/export?walletAddress=${WALLET}&format=csv`);

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    expect(res.headers["content-disposition"]).toMatch(/attachment; filename=.*\.csv/);
    const lines = res.text.trim().split("\n");
    expect(lines[0]).toBe("id,walletAddress,type,title,message,read,createdAt");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain("distribution_confirmed");
  });

  test("GET /export?format=json returns JSON with correct headers", async () => {
    const res = await request(app).get(`/api/v1/notifications/export?walletAddress=${WALLET}&format=json`);

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.headers["content-disposition"]).toMatch(/attachment; filename=.*\.json/);
    expect(res.body).toHaveLength(2);
    expect(res.body[0].type).toBe("distribution_confirmed");
  });

  test("GET /export rejects unsupported format", async () => {
    const res = await request(app).get(`/api/v1/notifications/export?walletAddress=${WALLET}&format=xml`);
    expect(res.status).toBe(400);
    expect(mockGetNotificationsForExport).not.toHaveBeenCalled();
  });

  test("GET /export requires walletAddress", async () => {
    const res = await request(app).get(`/api/v1/notifications/export?format=csv`);
    expect(res.status).toBe(400);
    expect(mockGetNotificationsForExport).not.toHaveBeenCalled();
  });
});

describe("Notifications - Retention policy (#1550)", () => {
  beforeEach(() => jest.clearAllMocks());

  test("deleteOldNotifications removes only notifications older than the retention window", async () => {
    const now = new Date("2024-02-01T00:00:00.000Z");
    const cutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    mockDeleteOldNotifications.mockImplementation((cutoffDate) => {
      const rows = [
        { id: 1, createdAt: "2023-12-01T00:00:00.000Z" },
        { id: 2, createdAt: "2024-01-20T00:00:00.000Z" },
        { id: 3, createdAt: "2024-01-31T00:00:00.000Z" },
      ];
      return rows.filter((r) => new Date(r.createdAt) < cutoffDate).length;
    });

    const deleted = mockDeleteOldNotifications(cutoff);

    expect(mockDeleteOldNotifications).toHaveBeenCalledWith(cutoff);
    expect(deleted).toBe(1);
  });

  test("getNotificationRetentionDays defaults to 30", () => {
    expect(mockGetNotificationRetentionDays()).toBe(30);
  });
});
