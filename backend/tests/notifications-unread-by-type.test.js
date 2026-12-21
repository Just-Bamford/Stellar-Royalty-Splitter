/**
 * Per-type unread notification counts stay accurate across every operation
 * that changes read/archived state (#1567).
 *
 * `tests/notifications.test.js` mocks the whole `database/notifications.js`
 * module, so it only proves the route forwards whatever the mock returns.
 * This suite runs the real SQL in `database/notifications.js` through the
 * real routes, against an in-memory SQLite database. It loads the real
 * better-sqlite3 binding by path, bypassing the global no-op mock, the same
 * way `tests/audit-trail.test.js` does.
 */
import { jest, describe, test, expect, beforeEach } from "@jest/globals";
import { createRequire } from "module";
import path from "path";
import express from "express";
import request from "supertest";

const require = createRequire(import.meta.url);
const Database = require(path.resolve("node_modules/better-sqlite3/lib/index.js"));

const db = new Database(":memory:");

// Same columns `database/notifications.js` reads and writes: the base table
// plus the `archived` and `channel` columns added by migration 27 (#1046).
db.exec(`
  CREATE TABLE notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    walletAddress TEXT NOT NULL,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT,
    data TEXT,
    read INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    channel TEXT NOT NULL DEFAULT 'in_app',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

await jest.unstable_mockModule("../src/database/core.js", () => ({
  db,
  countWrite: () => {},
}));

await jest.unstable_mockModule("../src/websocket.js", () => ({
  sendNotification: jest.fn(),
}));

await jest.unstable_mockModule("../src/services/sms-notifications.js", () => ({
  sendEventSms: jest.fn(() => ({ attempted: false, reason: "not_opted_in" })),
}));

const { createNotification } = await import("../src/database/notifications.js");
const { notificationsRouter } = await import("../src/routes/notifications.js");

const app = express();
app.use(express.json());
app.use("/api/v1/notifications", notificationsRouter);

const WALLET = "GA7E6YDRQKJ2JNOG27UPSCQ3FQ6U4X3QQGJKHNGF23T7QCI2FM6E3W2P";
const OTHER_WALLET = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";

function notify(walletAddress, type) {
  return Number(
    createNotification({ walletAddress, type, title: `${type} notification`, message: "test" }).id
  );
}

async function unreadByType(walletAddress = WALLET) {
  const res = await request(app).get(`/api/v1/notifications/${walletAddress}/unread-by-type`);
  expect(res.status).toBe(200);
  expect(res.body.success).toBe(true);
  return res.body.data;
}

async function unreadCount(walletAddress = WALLET) {
  const res = await request(app).get(`/api/v1/notifications/${walletAddress}/unread-count`);
  expect(res.status).toBe(200);
  return res.body.count;
}

/** The per-type breakdown must always add up to the overall unread count. */
async function expectCounts(expected, walletAddress = WALLET) {
  const byType = await unreadByType(walletAddress);
  expect(byType).toEqual(expected);
  const total = Object.values(expected).reduce((sum, n) => sum + n, 0);
  expect(await unreadCount(walletAddress)).toBe(total);
}

beforeEach(() => {
  db.exec("DELETE FROM notifications");
});

describe("GET /:walletAddress/unread-by-type against real SQL (#1567)", () => {
  test("is empty when the wallet has no notifications", async () => {
    await expectCounts({});
  });

  test("counts each type separately when notifications are created", async () => {
    notify(WALLET, "distribution_confirmed");
    notify(WALLET, "distribution_confirmed");
    notify(WALLET, "dispute_created");

    await expectCounts({ distribution_confirmed: 2, dispute_created: 1 });
  });

  test("creating a new notification of a type increases only that type by 1", async () => {
    notify(WALLET, "distribution_confirmed");
    notify(WALLET, "dispute_created");
    await expectCounts({ distribution_confirmed: 1, dispute_created: 1 });

    notify(WALLET, "dispute_created");

    await expectCounts({ distribution_confirmed: 1, dispute_created: 2 });
  });

  test("marking one notification read decreases only its type by 1", async () => {
    const first = notify(WALLET, "distribution_confirmed");
    notify(WALLET, "distribution_confirmed");
    notify(WALLET, "dispute_created");

    const res = await request(app).post(`/api/v1/notifications/${first}/read`);
    expect(res.status).toBe(200);

    await expectCounts({ distribution_confirmed: 1, dispute_created: 1 });
  });

  test("marking the last unread notification of a type read drops that type from the result", async () => {
    const only = notify(WALLET, "payment_failed");
    notify(WALLET, "dispute_created");

    await request(app).post(`/api/v1/notifications/${only}/read`).expect(200);

    // Types with zero unread rows are absent, not present with 0 (see the
    // route comment for #1180).
    await expectCounts({ dispute_created: 1 });
  });

  test("marking an already-read notification read again does not decrement twice", async () => {
    const id = notify(WALLET, "distribution_confirmed");
    notify(WALLET, "distribution_confirmed");

    await request(app).post(`/api/v1/notifications/${id}/read`).expect(200);
    await request(app).post(`/api/v1/notifications/${id}/read`).expect(200);

    await expectCounts({ distribution_confirmed: 1 });
  });

  test("bulk mark-all-read brings every type to zero", async () => {
    notify(WALLET, "distribution_confirmed");
    notify(WALLET, "distribution_confirmed");
    notify(WALLET, "dispute_created");
    notify(WALLET, "security_alert");

    const res = await request(app).post(`/api/v1/notifications/read-all/${WALLET}`);
    expect(res.status).toBe(200);

    await expectCounts({});
  });

  test("bulk mark-all-read for one wallet leaves another wallet's counts untouched", async () => {
    notify(WALLET, "distribution_confirmed");
    notify(OTHER_WALLET, "distribution_confirmed");
    notify(OTHER_WALLET, "dispute_created");

    await request(app).post(`/api/v1/notifications/read-all/${WALLET}`).expect(200);

    await expectCounts({});
    await expectCounts({ distribution_confirmed: 1, dispute_created: 1 }, OTHER_WALLET);
  });

  test("new notifications after a bulk read are counted from zero again", async () => {
    notify(WALLET, "dispute_created");
    await request(app).post(`/api/v1/notifications/read-all/${WALLET}`).expect(200);

    notify(WALLET, "dispute_created");

    await expectCounts({ dispute_created: 1 });
  });

  test("marking a read notification unread increases its type by 1", async () => {
    const id = notify(WALLET, "governance_proposal");
    await request(app).post(`/api/v1/notifications/read-all/${WALLET}`).expect(200);
    await expectCounts({});

    await request(app).post(`/api/v1/notifications/${id}/unread`).expect(200);

    await expectCounts({ governance_proposal: 1 });
  });

  test("archiving an unread notification removes it from the count, unarchiving restores it", async () => {
    const id = notify(WALLET, "distribution_completed");
    notify(WALLET, "distribution_completed");

    await request(app).post(`/api/v1/notifications/${id}/archive`).expect(200);
    await expectCounts({ distribution_completed: 1 });

    await request(app).post(`/api/v1/notifications/${id}/unarchive`).expect(200);
    await expectCounts({ distribution_completed: 2 });
  });

  test("bulk mark-all-read skips archived notifications, so they come back unread when unarchived", async () => {
    // `markAllNotificationsRead` only touches `archived = 0` rows. This pins
    // that behaviour: an archived unread notification keeps its unread
    // state and is counted again once it is restored.
    const archived = notify(WALLET, "security_alert");
    notify(WALLET, "security_alert");
    await request(app).post(`/api/v1/notifications/${archived}/archive`).expect(200);

    await request(app).post(`/api/v1/notifications/read-all/${WALLET}`).expect(200);
    await expectCounts({});

    await request(app).post(`/api/v1/notifications/${archived}/unarchive`).expect(200);
    await expectCounts({ security_alert: 1 });
  });

  test("deleting an unread notification decreases its type by 1", async () => {
    const id = notify(WALLET, "payment_received");
    notify(WALLET, "payment_received");
    notify(WALLET, "dispute_resolved");

    await request(app).delete(`/api/v1/notifications/${id}`).expect(200);

    await expectCounts({ payment_received: 1, dispute_resolved: 1 });
  });

  test("deleting a read notification leaves the unread counts unchanged", async () => {
    const id = notify(WALLET, "payment_received");
    notify(WALLET, "payment_received");
    await request(app).post(`/api/v1/notifications/${id}/read`).expect(200);

    await request(app).delete(`/api/v1/notifications/${id}`).expect(200);

    await expectCounts({ payment_received: 1 });
  });

  test("stays consistent through a mixed sequence of operations", async () => {
    const d1 = notify(WALLET, "distribution_confirmed");
    const d2 = notify(WALLET, "distribution_confirmed");
    const x1 = notify(WALLET, "dispute_created");
    await expectCounts({ distribution_confirmed: 2, dispute_created: 1 });

    await request(app).post(`/api/v1/notifications/${d1}/read`).expect(200);
    await expectCounts({ distribution_confirmed: 1, dispute_created: 1 });

    const x2 = notify(WALLET, "dispute_created");
    await expectCounts({ distribution_confirmed: 1, dispute_created: 2 });

    await request(app).post(`/api/v1/notifications/${x1}/archive`).expect(200);
    await expectCounts({ distribution_confirmed: 1, dispute_created: 1 });

    await request(app).delete(`/api/v1/notifications/${x2}`).expect(200);
    await expectCounts({ distribution_confirmed: 1 });

    await request(app).post(`/api/v1/notifications/read-all/${WALLET}`).expect(200);
    await expectCounts({});

    await request(app).post(`/api/v1/notifications/${d2}/unread`).expect(200);
    await request(app).post(`/api/v1/notifications/${x1}/unarchive`).expect(200);
    await expectCounts({ distribution_confirmed: 1, dispute_created: 1 });
  });
});
