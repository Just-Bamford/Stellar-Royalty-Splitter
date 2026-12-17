/**
 * Tests for the vesting routes — closes #1524.
 *
 * Verifies that the route ordering fix makes /releasable and
 * /statistics/:beneficiary reachable alongside /:scheduleId, and that
 * invalid IDs still return 404.
 *
 * All three endpoints (/releasable, /statistics/:beneficiary, /:scheduleId)
 * are exercised in a single test run to confirm there are no routing collisions.
 */
import { jest, describe, test, expect, beforeEach } from "@jest/globals";
import request from "supertest";

// ─── Stellar address used as the beneficiary in statistics tests ──────────────
const BENEFICIARY = "GABC1234567890ABCDEF1234567890ABCDEF1234567890ABCDEF123456";

// ─── Mock database helpers ────────────────────────────────────────────────────

const mockGetSchedulesWithReleasableTokens = jest.fn();
const mockGetVestingSchedule = jest.fn();
const mockCalculateVestedAmount = jest.fn();
const mockGetVestingStatistics = jest.fn();
const mockGetVestingSchedulesByBeneficiary = jest.fn();
const mockGetVestingSchedulesByContract = jest.fn();
const mockGetVestingReleaseHistory = jest.fn();
const mockCreateVestingSchedule = jest.fn();
const mockReleaseVestedTokens = jest.fn();
const mockCancelVestingSchedule = jest.fn();
const mockAddAuditEntry = jest.fn();

await jest.unstable_mockModule("../src/database/index.js", () => ({
  getSchedulesWithReleasableTokens: mockGetSchedulesWithReleasableTokens,
  getVestingSchedule: mockGetVestingSchedule,
  calculateVestedAmount: mockCalculateVestedAmount,
  getVestingStatistics: mockGetVestingStatistics,
  getVestingSchedulesByBeneficiary: mockGetVestingSchedulesByBeneficiary,
  getVestingSchedulesByContract: mockGetVestingSchedulesByContract,
  getVestingReleaseHistory: mockGetVestingReleaseHistory,
  createVestingSchedule: mockCreateVestingSchedule,
  releaseVestedTokens: mockReleaseVestedTokens,
  cancelVestingSchedule: mockCancelVestingSchedule,
  addAuditEntry: mockAddAuditEntry,
  initializeDatabase: jest.fn(),
  getMigrationVersion: jest.fn(() => 1),
}));

// Mock RBAC so we can control the role per test via x-role header
await jest.unstable_mockModule("../src/middleware/rbac.js", () => ({
  attachRole: (req, _res, next) => {
    req.role = req.headers["x-role"] ?? "viewer";
    req.user =
      req.role !== "viewer"
        ? { walletAddress: req.headers["x-wallet"] ?? "GADMIN" }
        : null;
    next();
  },
  requireRole: (minRole) => {
    const ROLES = ["viewer", "collaborator", "operator", "admin"];
    const minIndex = ROLES.indexOf(minRole);
    return (req, res, next) => {
      const callerIndex = ROLES.indexOf(req.role ?? "viewer");
      if (callerIndex >= minIndex) return next();
      return res.status(403).json({ success: false, error: "forbidden" });
    };
  },
}));

// ─── Minimal validation stub ──────────────────────────────────────────────────

await jest.unstable_mockModule("../src/validation.js", () => ({
  validateStellarAddress: (address, res) => {
    // Accept any string that starts with 'G' and is long enough for tests
    if (!address || !address.startsWith("G")) {
      res.status(400).json({ success: false, error: "invalid_address" });
      return false;
    }
    return true;
  },
  validateContractId: (_id, _res) => true,
}));

// ─── Build Express app ────────────────────────────────────────────────────────

import express from "express";
const { vestingRouter } = await import("../src/routes/vesting.js");

const app = express();
app.use(express.json());
app.use("/api/v1", vestingRouter);

// ─── Helpers ──────────────────────────────────────────────────────────────────

const SCHEDULE = {
  id: 42,
  contractId: "CONTRACT-1",
  beneficiary: BENEFICIARY,
  totalAmount: 1000,
  releasedAmount: 0,
  status: "active",
};

const VESTED = { vestedAmount: 500, releasableAmount: 500 };

beforeEach(() => {
  jest.clearAllMocks();
});

// ─── Route collision tests (the core of #1524) ────────────────────────────────

describe("Route ordering — no collisions between literal and parameterised paths", () => {
  test("GET /releasable, GET /statistics/:beneficiary, and GET /:scheduleId all respond correctly in a single run", async () => {
    // /releasable
    mockGetSchedulesWithReleasableTokens.mockReturnValue([SCHEDULE]);

    const releasableRes = await request(app)
      .get("/api/v1/vesting/releasable")
      .set("x-role", "admin");

    expect(releasableRes.status).toBe(200);
    expect(releasableRes.body.success).toBe(true);
    expect(Array.isArray(releasableRes.body.schedules)).toBe(true);

    // /statistics/:beneficiary
    mockGetVestingStatistics.mockReturnValue({ total: 1000, vested: 500 });

    const statsRes = await request(app)
      .get(`/api/v1/vesting/statistics/${BENEFICIARY}`)
      .set("x-role", "viewer");

    expect(statsRes.status).toBe(200);
    expect(statsRes.body.success).toBe(true);
    expect(statsRes.body.statistics).toBeDefined();

    // /:scheduleId
    mockGetVestingSchedule.mockReturnValue(SCHEDULE);
    mockCalculateVestedAmount.mockReturnValue(VESTED);

    const scheduleRes = await request(app)
      .get("/api/v1/vesting/42")
      .set("x-role", "viewer");

    expect(scheduleRes.status).toBe(200);
    expect(scheduleRes.body.success).toBe(true);
    expect(scheduleRes.body.schedule).toMatchObject({ id: 42 });
  });
});

// ─── GET /vesting/releasable ──────────────────────────────────────────────────

describe("GET /api/v1/vesting/releasable", () => {
  test("returns 200 with schedules array for admin", async () => {
    mockGetSchedulesWithReleasableTokens.mockReturnValue([SCHEDULE, { ...SCHEDULE, id: 43 }]);

    const res = await request(app)
      .get("/api/v1/vesting/releasable")
      .set("x-role", "admin");

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(Array.isArray(res.body.schedules)).toBe(true);
    expect(res.body.schedules).toHaveLength(2);
  });

  test("returns 200 with empty array when no releasable schedules exist", async () => {
    mockGetSchedulesWithReleasableTokens.mockReturnValue([]);

    const res = await request(app)
      .get("/api/v1/vesting/releasable")
      .set("x-role", "admin");

    expect(res.status).toBe(200);
    expect(res.body.schedules).toEqual([]);
  });

  test("returns 403 for non-admin callers", async () => {
    const res = await request(app)
      .get("/api/v1/vesting/releasable")
      .set("x-role", "viewer");

    expect(res.status).toBe(403);
    expect(mockGetSchedulesWithReleasableTokens).not.toHaveBeenCalled();
  });

  test("returns 500 when the database throws", async () => {
    mockGetSchedulesWithReleasableTokens.mockImplementation(() => {
      throw new Error("db error");
    });

    const res = await request(app)
      .get("/api/v1/vesting/releasable")
      .set("x-role", "admin");

    expect(res.status).toBe(500);
  });
});

// ─── GET /vesting/:scheduleId ─────────────────────────────────────────────────

describe("GET /api/v1/vesting/:scheduleId", () => {
  test("returns 200 with correct schedule for a valid ID", async () => {
    mockGetVestingSchedule.mockReturnValue(SCHEDULE);
    mockCalculateVestedAmount.mockReturnValue(VESTED);

    const res = await request(app)
      .get("/api/v1/vesting/42")
      .set("x-role", "viewer");

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.schedule).toMatchObject({ id: 42, contractId: "CONTRACT-1" });
    expect(mockGetVestingSchedule).toHaveBeenCalledWith(42);
  });

  test("returns 404 for an invalid / unknown schedule ID", async () => {
    mockGetVestingSchedule.mockReturnValue(null);

    const res = await request(app)
      .get("/api/v1/vesting/9999")
      .set("x-role", "viewer");

    expect(res.status).toBe(404);
    expect(res.body.code).toBe("not_found");
  });

  test("does NOT match the literal segment 'releasable' as a scheduleId", async () => {
    // If route ordering is broken, this call would reach /:scheduleId with
    // scheduleId="releasable" instead of the /releasable handler.
    mockGetSchedulesWithReleasableTokens.mockReturnValue([]);

    const res = await request(app)
      .get("/api/v1/vesting/releasable")
      .set("x-role", "admin");

    // The /releasable handler was reached (not /:scheduleId)
    expect(res.status).toBe(200);
    expect(mockGetSchedulesWithReleasableTokens).toHaveBeenCalled();
    expect(mockGetVestingSchedule).not.toHaveBeenCalled();
  });
});

// ─── GET /vesting/statistics/:beneficiary ────────────────────────────────────

describe("GET /api/v1/vesting/statistics/:beneficiary", () => {
  test("returns 200 with statistics for a valid beneficiary address", async () => {
    mockGetVestingStatistics.mockReturnValue({ total: 1200, vested: 600 });

    const res = await request(app)
      .get(`/api/v1/vesting/statistics/${BENEFICIARY}`)
      .set("x-role", "viewer");

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.statistics).toEqual({ total: 1200, vested: 600 });
    expect(mockGetVestingStatistics).toHaveBeenCalledWith(BENEFICIARY);
  });

  test("returns 400 for a non-Stellar address", async () => {
    const res = await request(app)
      .get("/api/v1/vesting/statistics/not-an-address")
      .set("x-role", "viewer");

    expect(res.status).toBe(400);
    expect(mockGetVestingStatistics).not.toHaveBeenCalled();
  });
});

// ─── POST /vesting/:scheduleId/cancel — ownership checks (#1545) ──────────────

describe("POST /api/v1/vesting/:scheduleId/cancel — ownership", () => {
  const OWNER = "GOWNER1234567890ABCDEF1234567890ABCDEF1234567890ABCDEF1234";
  const OTHER_USER = "GOTHER1234567890ABCDEF1234567890ABCDEF1234567890ABCDEF1234";

  const OWNED_SCHEDULE = {
    ...SCHEDULE,
    beneficiary: OWNER,
    creator: OWNER,
    owner: OWNER,
  };

  test("returns 403 forbidden when a non-owner, non-admin tries to cancel", async () => {
    mockGetVestingSchedule.mockReturnValue(OWNED_SCHEDULE);

    const res = await request(app)
      .post("/api/v1/vesting/42/cancel")
      .set("x-role", "operator")
      .set("x-wallet", OTHER_USER)
      .send({});

    expect(res.status).toBe(403);
    expect(res.body.error).toBe("forbidden");
    expect(mockCancelVestingSchedule).not.toHaveBeenCalled();
  });

  test("does not leak schedule existence to unauthorized callers", async () => {
    mockGetVestingSchedule.mockReturnValue(OWNED_SCHEDULE);

    const existingRes = await request(app)
      .post("/api/v1/vesting/42/cancel")
      .set("x-role", "operator")
      .set("x-wallet", OTHER_USER)
      .send({});

    mockGetVestingSchedule.mockReturnValue(null);

    const missingRes = await request(app)
      .post("/api/v1/vesting/9999/cancel")
      .set("x-role", "operator")
      .set("x-wallet", OTHER_USER)
      .send({});

    expect(existingRes.status).toBe(403);
    expect(missingRes.status).toBe(403);
    expect(existingRes.body).toEqual(missingRes.body);
    expect(mockCancelVestingSchedule).not.toHaveBeenCalled();
  });

  test("allows the owner to cancel their own schedule", async () => {
    mockGetVestingSchedule.mockReturnValue(OWNED_SCHEDULE);
    mockCancelVestingSchedule.mockReturnValue({ ...OWNED_SCHEDULE, status: "cancelled" });

    const res = await request(app)
      .post("/api/v1/vesting/42/cancel")
      .set("x-role", "operator")
      .set("x-wallet", OWNER)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockCancelVestingSchedule).toHaveBeenCalledWith(42);
  });

  test("allows an admin to cancel any schedule", async () => {
    mockGetVestingSchedule.mockReturnValue(OWNED_SCHEDULE);
    mockCancelVestingSchedule.mockReturnValue({ ...OWNED_SCHEDULE, status: "cancelled" });

    const res = await request(app)
      .post("/api/v1/vesting/42/cancel")
      .set("x-role", "admin")
      .set("x-wallet", "GADMIN")
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockCancelVestingSchedule).toHaveBeenCalledWith(42);
  });

  test("checks ownership before performing any database mutation", async () => {
    mockGetVestingSchedule.mockReturnValue(OWNED_SCHEDULE);

    const res = await request(app)
      .post("/api/v1/vesting/42/cancel")
      .set("x-role", "operator")
      .set("x-wallet", OTHER_USER)
      .send({});

    expect(res.status).toBe(403);
    expect(mockCancelVestingSchedule).not.toHaveBeenCalled();
    expect(mockAddAuditEntry).not.toHaveBeenCalled();
  });
});
