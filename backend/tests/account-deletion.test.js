import { describe, test, expect, beforeEach } from "@jest/globals";
import request from "supertest";
import express from "express";

import {
  createAccountService,
  hashPassword,
  verifyPassword,
  DELETION_WINDOW_MS,
  MAX_REASON_LENGTH,
} from "../src/services/account-deletion.js";
import { createAccountsRouter } from "../src/routes/accounts.js";
import { errorHandler, notFoundHandler } from "../src/error-response.js";

const WALLET = "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI";
const GOOD_PASSWORD = "correct horse battery";

function fakeRepo() {
  const users = new Map([
    [1, { id: 1, walletAddress: WALLET, role: "collaborator", active: 1, passwordHash: null }],
  ]);
  const requests = [];
  const audit = [];
  const prefs = new Map([[WALLET, { walletAddress: WALLET, paymentMethod: "usdc", updatedAt: "2026-01-01" }]]);
  const apiKeys = new Set([1]);
  let nextRequestId = 1;
  return {
    users,
    requests,
    audit,
    prefs,
    apiKeys,
    getAccountById: (id) => users.get(id) ?? null,
    setAccountPasswordHash: (id, hash) => {
      users.get(id).passwordHash = hash;
    },
    findPendingDeletionRequest: (userId) =>
      [...requests].reverse().find((r) => r.userId === userId && r.status === "pending") ?? null,
    createDeletionRequest: (data) => {
      for (const r of requests) if (r.userId === data.userId && r.status === "pending") r.status = "expired";
      const row = { id: nextRequestId++, ...data, status: "pending", completedAt: null };
      requests.push(row);
      return row.id;
    },
    markDeletionRequestExpired: (id) => {
      requests.find((r) => r.id === id).status = "expired";
    },
    deleteAccountData: ({ requestId, userId, walletAddress, reason, at }) => {
      apiKeys.delete(userId);
      prefs.delete(walletAddress);
      users.delete(userId);
      requests.find((r) => r.id === requestId).status = "completed";
      const entry = { requestId, userId, walletAddress, reason, timestamp: at, action: "account_deleted" };
      audit.push(entry);
      return entry;
    },
    exportAccountRecords: (userId, walletAddress) => ({
      account: { id: userId, walletAddress, role: "collaborator" },
      paymentPreference: prefs.get(walletAddress) ?? null,
      emailDigestSubscription: null,
    }),
  };
}

function makeService(repo, startMs = Date.parse("2026-06-01T12:00:00Z")) {
  let t = startMs;
  const service = createAccountService({ repo, now: () => t });
  return {
    service,
    advance: (ms) => {
      t += ms;
    },
  };
}

describe("password hashing (#1634)", () => {
  test("verifies the right password only", async () => {
    const stored = await hashPassword(GOOD_PASSWORD);
    expect(stored.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword(GOOD_PASSWORD, stored)).toBe(true);
    expect(await verifyPassword("wrong password here", stored)).toBe(false);
    expect(await verifyPassword(GOOD_PASSWORD, "not-a-hash")).toBe(false);
    expect(await verifyPassword(GOOD_PASSWORD, null)).toBe(false);
  });
});

describe("account deletion service (#1634)", () => {
  let repo;
  let clock;

  beforeEach(() => {
    repo = fakeRepo();
    clock = makeService(repo);
  });

  test("password must be set before deletion can be requested", async () => {
    await expect(clock.service.requestDeletion(1, { password: GOOD_PASSWORD })).rejects.toMatchObject({
      status: 409,
      code: "password_not_set",
    });
  });

  test("short passwords are rejected when setting", async () => {
    await expect(clock.service.setPassword(1, { newPassword: "short" })).rejects.toMatchObject({
      status: 400,
      code: "weak_password",
    });
  });

  test("changing an existing password requires the current one", async () => {
    await clock.service.setPassword(1, { newPassword: GOOD_PASSWORD });
    await expect(
      clock.service.setPassword(1, { newPassword: "another long password" })
    ).rejects.toMatchObject({ status: 400, code: "password_required" });
    await expect(
      clock.service.setPassword(1, { newPassword: "another long password", currentPassword: "nope nope nope" })
    ).rejects.toMatchObject({ status: 403, code: "invalid_password" });
  });

  test("wrong password does not open a deletion request", async () => {
    await clock.service.setPassword(1, { newPassword: GOOD_PASSWORD });
    await expect(clock.service.requestDeletion(1, { password: "wrong password here" })).rejects.toMatchObject({
      status: 403,
      code: "invalid_password",
    });
    expect(repo.requests).toHaveLength(0);
  });

  test("a correct password opens a request with a 24-hour window and stores the reason", async () => {
    await clock.service.setPassword(1, { newPassword: GOOD_PASSWORD });
    const result = await clock.service.requestDeletion(1, { password: GOOD_PASSWORD, reason: "  moving away  " });

    expect(result.status).toBe("pending");
    expect(Date.parse(result.expiresAt) - Date.parse(result.requestedAt)).toBe(DELETION_WINDOW_MS);
    expect(repo.requests[0].reason).toBe("moving away");
    expect(repo.users.has(1)).toBe(true);
  });

  test("overlong reasons are rejected", async () => {
    await clock.service.setPassword(1, { newPassword: GOOD_PASSWORD });
    await expect(
      clock.service.requestDeletion(1, { password: GOOD_PASSWORD, reason: "x".repeat(MAX_REASON_LENGTH + 1) })
    ).rejects.toMatchObject({ status: 400, code: "invalid_reason" });
  });

  test("confirming within the window deletes the account data and writes an audit entry", async () => {
    await clock.service.setPassword(1, { newPassword: GOOD_PASSWORD });
    await clock.service.requestDeletion(1, { password: GOOD_PASSWORD, reason: "closing" });
    clock.advance(23 * 60 * 60 * 1000);

    const result = await clock.service.confirmDeletion(1, { password: GOOD_PASSWORD });

    expect(result.status).toBe("deleted");
    expect(repo.users.has(1)).toBe(false);
    expect(repo.apiKeys.has(1)).toBe(false);
    expect(repo.prefs.has(WALLET)).toBe(false);
    expect(repo.audit).toHaveLength(1);
    expect(repo.audit[0]).toMatchObject({ userId: 1, reason: "closing", action: "account_deleted" });
    expect(repo.audit[0].timestamp).toBe(result.deletedAt);
  });

  test("confirming after the window closes is refused and deletes nothing", async () => {
    await clock.service.setPassword(1, { newPassword: GOOD_PASSWORD });
    await clock.service.requestDeletion(1, { password: GOOD_PASSWORD });
    clock.advance(DELETION_WINDOW_MS + 1000);

    await expect(clock.service.confirmDeletion(1, { password: GOOD_PASSWORD })).rejects.toMatchObject({
      status: 410,
      code: "deletion_window_expired",
    });
    expect(repo.users.has(1)).toBe(true);
    expect(repo.requests[0].status).toBe("expired");
    expect(repo.audit).toHaveLength(0);
  });

  test("confirmation needs the password again and a pending request", async () => {
    await clock.service.setPassword(1, { newPassword: GOOD_PASSWORD });
    await expect(clock.service.confirmDeletion(1, { password: GOOD_PASSWORD })).rejects.toMatchObject({
      status: 409,
      code: "no_pending_deletion",
    });
    await clock.service.requestDeletion(1, { password: GOOD_PASSWORD });
    await expect(clock.service.confirmDeletion(1, { password: "wrong password here" })).rejects.toMatchObject({
      status: 403,
    });
    expect(repo.users.has(1)).toBe(true);
  });

  test("export returns account data without the password hash", async () => {
    await clock.service.setPassword(1, { newPassword: GOOD_PASSWORD });
    const data = await clock.service.exportAccount(1);
    expect(data.paymentPreference).toMatchObject({ paymentMethod: "usdc" });
    expect(JSON.stringify(data)).not.toContain("scrypt$");
  });
});

describe("account routes (#1634)", () => {
  function buildApp(service) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = req.headers["x-test-user"] ? { id: 1, walletAddress: WALLET } : null;
      next();
    });
    app.use("/api/v1/accounts", createAccountsRouter({ service }));
    app.use(notFoundHandler);
    app.use(errorHandler);
    return app;
  }

  let repo;
  let app;

  beforeEach(() => {
    repo = fakeRepo();
    app = buildApp(makeService(repo).service);
  });

  test("every account route requires an API key", async () => {
    expect((await request(app).get("/api/v1/accounts/me/export")).status).toBe(401);
    expect((await request(app).delete("/api/v1/accounts/me").send({ password: GOOD_PASSWORD })).status).toBe(401);
  });

  test("DELETE opens the window (202) and confirm deletes (200)", async () => {
    const auth = { "x-test-user": "1" };
    await request(app).put("/api/v1/accounts/me/password").set(auth).send({ newPassword: GOOD_PASSWORD }).expect(200);

    const opened = await request(app)
      .delete("/api/v1/accounts/me")
      .set(auth)
      .send({ password: GOOD_PASSWORD, reason: "test" })
      .expect(202);
    expect(opened.body).toMatchObject({ status: "pending" });
    expect(opened.body.expiresAt).toBeDefined();

    const confirmed = await request(app)
      .post("/api/v1/accounts/me/deletion/confirm")
      .set(auth)
      .send({ password: GOOD_PASSWORD })
      .expect(200);
    expect(confirmed.body.status).toBe("deleted");
    expect(repo.users.has(1)).toBe(false);
  });

  test("a wrong password on DELETE returns 403 with a standard error body", async () => {
    const auth = { "x-test-user": "1" };
    await request(app).put("/api/v1/accounts/me/password").set(auth).send({ newPassword: GOOD_PASSWORD });
    const res = await request(app).delete("/api/v1/accounts/me").set(auth).send({ password: "wrong password here" });
    expect(res.status).toBe(403);
    expect(res.body.error ?? res.body).toBeTruthy();
    expect(repo.requests).toHaveLength(0);
  });
});
