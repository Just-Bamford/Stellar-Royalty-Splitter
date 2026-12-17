import express from "express";
import { sendError } from "../error-response.js";
import { validateStellarAddress, validateContractId } from "../validation.js";
import {
  createVestingSchedule,
  calculateVestedAmount,
  releaseVestedTokens,
  getVestingSchedule,
  getVestingSchedulesByBeneficiary,
  getVestingSchedulesByContract,
  getVestingReleaseHistory,
  getSchedulesWithReleasableTokens,
  cancelVestingSchedule,
  getVestingStatistics,
  addAuditEntry,
} from "../database/index.js";
import { attachRole, requireRole } from "../middleware/rbac.js";
import { invalidateContractCache } from "../cache.js";
import { validatePagination } from "../pagination.js";
import logger from "../logger.js";

const router = express.Router();

/**
 * #1545: Shared ownership authorization check for vesting schedule mutations.
 *
 * Returns true when the caller is allowed to mutate the schedule, otherwise
 * sends a generic 403 "forbidden" response (without leaking whether the
 * schedule exists) and returns false.
 */
function authorizeScheduleMutation(req, res, schedule) {
  const caller = req.user?.walletAddress;
  const isAdmin = req.user?.role === "admin";

  if (isAdmin) return true;

  const owner = schedule?.createdBy;
  if (caller && owner && caller === owner) return true;

  sendError(res, 403, "forbidden", "You are not authorized to modify this schedule");
  return false;
}

/**
 * #983: Time-locked vesting contracts for team incentives
 *
 * ROUTE ORDERING NOTE (#1524):
 * Express matches routes in definition order. All routes with literal path
 * segments (e.g. /releasable, /beneficiary/:address, /statistics/:beneficiary,
 * /contract/:contractId) MUST be defined BEFORE the parameterised route
 * /:scheduleId. If /:scheduleId appears first, Express treats the literal
 * segment as the scheduleId parameter, making those specific routes
 * unreachable. Always add new literal-segment routes above /:scheduleId.
 */

/**
 * POST /api/v1/vesting/create
 * Create a new vesting schedule
 */
router.post("/vesting/create", attachRole, requireRole("admin"), (req, res) => {
  try {
    const {
      contractId,
      beneficiary,
      totalAmount,
      tokenAddress,
      startTime,
      cliffDuration,
      vestingDuration,
      createdBy,
    } = req.body;

    if (!contractId || !beneficiary || !totalAmount || !tokenAddress || !startTime || !cliffDuration || !vestingDuration) {
      return sendError(res, 400, "validation_failed", "Missing required fields");
    }

    if (!validateStellarAddress(beneficiary, res)) return;
    if (!validateContractId(tokenAddress, res)) return;

    const scheduleId = createVestingSchedule({
      contractId,
      beneficiary,
      totalAmount,
      tokenAddress,
      startTime,
      cliffDuration,
      vestingDuration,
      createdBy: createdBy || req.user?.walletAddress || "admin",
    });

    // #1544: Invalidate cached contract data synchronously after mutation.
    invalidateContractCache(contractId);

    // Add audit log entry
    addAuditEntry({
      contractId,
      action: "vesting_schedule_created",
      user: createdBy || req.user?.walletAddress || "admin",
      details: {
        scheduleId,
        beneficiary,
        totalAmount,
        cliffDuration,
        vestingDuration,
      },
      category: "admin_action",
      severity: "info",
    });

    res.json({
      success: true,
      scheduleId,
      message: "Vesting schedule created successfully",
    });
  } catch (err) {
    logger.error("Failed to create vesting schedule", { error: err.message });
    return sendError(res, 500, "server_error", "Failed to create vesting schedule");
  }
});

/**
 * GET /api/v1/vesting/releasable
 * Get all schedules with releasable tokens (admin only).
 *
 * MUST remain before GET /vesting/:scheduleId — see route ordering note above.
 */
router.get("/vesting/releasable", attachRole, requireRole("admin"), (req, res) => {
  try {
    let pagination;
    try {
      pagination = validatePagination(req.query.limit, req.query.offset);
    } catch (err) {
      return sendError(res, 400, "invalid_pagination", err.message);
    }

    const allSchedules = getSchedulesWithReleasableTokens();
    const schedules = allSchedules.slice(
      pagination.offset,
      pagination.offset + pagination.limit
    );

    res.json({
      success: true,
      schedules,
      pagination: {
        limit: pagination.limit,
        offset: pagination.offset,
        total: allSchedules.length,
      },
    });
  } catch (err) {
    logger.error("Failed to get releasable schedules", { error: err.message });
    return sendError(res, 500, "server_error", "Failed to get releasable schedules");
  }
});

/**
 * GET /api/v1/vesting/beneficiary/:address
 * Get all vesting schedules for a beneficiary.
 *
 * MUST remain before GET /vesting/:scheduleId — see route ordering note above.
 */
router.get("/vesting/beneficiary/:address", attachRole, requireRole("viewer"), (req, res) => {
  try {
    const { address } = req.params;
    if (!validateStellarAddress(address, res)) return;

    let pagination;
    try {
      pagination = validatePagination(req.query.limit, req.query.offset);
    } catch (err) {
      return sendError(res, 400, "invalid_pagination", err.message);
    }

    const allSchedules = getVestingSchedulesByBeneficiary(address);
    const schedules = allSchedules.slice(
      pagination.offset,
      pagination.offset + pagination.limit
    );

    // Calculate current vested amounts for each schedule
    const schedulesWithVested = schedules.map((schedule) => {
      const vested = calculateVestedAmount(schedule.id);
      return {
        ...schedule,
        ...vested,
      };
    });

    res.json({
      success: true,
      schedules: schedulesWithVested,
      pagination: {
        limit: pagination.limit,
        offset: pagination.offset,
        total: allSchedules.length,
      },
    });
  } catch (err) {
    logger.error("Failed to get beneficiary schedules", { error: err.message });
    return sendError(res, 500, "server_error", "Failed to get beneficiary schedules");
  }
});

/**
 * GET /api/v1/vesting/statistics/:beneficiary
 * Get vesting statistics for a beneficiary.
 *
 * MUST remain before GET /vesting/:scheduleId — see route ordering note above.
 */
router.get("/vesting/statistics/:beneficiary", attachRole, requireRole("viewer"), (req, res) => {
  try {
    const { beneficiary } = req.params;
    if (!validateStellarAddress(beneficiary, res)) return;
    const stats = getVestingStatistics(beneficiary);

    res.json({
      success: true,
      statistics: stats,
    });
  } catch (err) {
    logger.error("Failed to get vesting statistics", { error: err.message });
    return sendError(res, 500, "server_error", "Failed to get vesting statistics");
  }
});

/**
 * GET /api/v1/vesting/contract/:contractId
 * Get all vesting schedules for a contract.
 *
 * MUST remain before GET /vesting/:scheduleId — see route ordering note above.
 */
router.get("/vesting/contract/:contractId", attachRole, requireRole("viewer"), (req, res) => {
  try {
    const { contractId } = req.params;

    let pagination;
    try {
      pagination = validatePagination(req.query.limit, req.query.offset);
    } catch (err) {
      return sendError(res, 400, "invalid_pagination", err.message);
    }

    const allSchedules = getVestingSchedulesByContract(contractId);
    const schedules = allSchedules.slice(
      pagination.offset,
      pagination.offset + pagination.limit
    );

    // Calculate current vested amounts for each schedule
    const schedulesWithVested = schedules.map((schedule) => {
      const vested = calculateVestedAmount(schedule.id);
      return {
        ...schedule,
        ...vested,
      };
    });

    res.json({
      success: true,
      schedules: schedulesWithVested,
      pagination: {
        limit: pagination.limit,
        offset: pagination.offset,
        total: allSchedules.length,
      },
    });
  } catch (err) {
    logger.error("Failed to get contract schedules", { error: err.message });
    return sendError(res, 500, "server_error", "Failed to get contract schedules");
  }
});

// ─── Parameterised routes (:scheduleId) ──────────────────────────────────────
// All literal-segment routes above MUST stay above this line.

/**
 * GET /api/v1/vesting/:scheduleId
 * Get vesting schedule details with current vested amount.
 */
router.get("/vesting/:scheduleId", attachRole, requireRole("viewer"), (req, res) => {
  try {
    const { scheduleId } = req.params;
    const schedule = getVestingSchedule(parseInt(scheduleId));

    if (!schedule) {
      return sendError(res, 404, "not_found", "Vesting schedule not found");
    }

    const vested = calculateVestedAmount(parseInt(scheduleId));

    res.json({
      success: true,
      schedule,
      ...vested,
    });
  } catch (err) {
    logger.error("Failed to get vesting schedule", { error: err.message });
    return sendError(res, 500, "server_error", "Failed to get vesting schedule");
  }
});

/**
 * POST /api/v1/vesting/:scheduleId/release
 * Release vested tokens
 */
router.post("/vesting/:scheduleId/release", attachRole, requireRole("operator"), (req, res) => {
  try {
    const { scheduleId } = req.params;
    const { amount, txHash } = req.body;

    if (!amount || !txHash) {
      return sendError(res, 400, "validation_failed", "amount and txHash are required");
    }

    // #1545: Ownership check must happen before any database mutation.
    const schedule = getVestingSchedule(parseInt(scheduleId));
    if (!authorizeScheduleMutation(req, res, schedule)) return;

    const result = releaseVestedTokens(parseInt(scheduleId), amount, txHash);

    // #1544: Invalidate cached contract data synchronously after mutation.
    invalidateContractCache(schedule.contractId);

    // Add audit log entry
    addAuditEntry({
      contractId: schedule.contractId,
      action: "vesting_tokens_released",
      user: req.user?.walletAddress || "system",
      details: {
        scheduleId: parseInt(scheduleId),
        amount,
        txHash,
        remaining: result.remaining,
      },
      category: "transaction",
      severity: "info",
    });

    res.json({
      success: true,
      ...result,
      message: "Vested tokens released successfully",
    });
  } catch (err) {
    logger.error("Failed to release vested tokens", { error: err.message });
    if (err.message.includes("Cannot release") || err.message.includes("not found")) {
      return sendError(res, 400, "invalid_request", err.message);
    }
    return sendError(res, 500, "server_error", "Failed to release vested tokens");
  }
});

/**
 * GET /api/v1/vesting/:scheduleId/releases
 * Get release history for a schedule
 */
router.get("/vesting/:scheduleId/releases", attachRole, requireRole("viewer"), (req, res) => {
  try {
    const { scheduleId } = req.params;
    const releases = getVestingReleaseHistory(parseInt(scheduleId));

    res.json({
      success: true,
      releases,
    });
  } catch (err) {
    logger.error("Failed to get release history", { error: err.message });
    return sendError(res, 500, "server_error", "Failed to get release history");
  }
});

/**
 * POST /api/v1/vesting/:scheduleId/cancel
 * Cancel a vesting schedule (owner or admin)
 */
router.post("/vesting/:scheduleId/cancel", attachRole, requireRole("operator"), (req, res) => {
  try {
    const { scheduleId } = req.params;
    const { reason } = req.body;
    const cancelledBy = req.user?.walletAddress || "admin";

    // #1545: Ownership check must happen before any database mutation.
    const schedule = getVestingSchedule(parseInt(scheduleId));
    if (!authorizeScheduleMutation(req, res, schedule)) return;

    cancelVestingSchedule(parseInt(scheduleId), cancelledBy, reason || "Cancelled by owner");

    // #1544: Invalidate cached contract data synchronously after mutation.
    invalidateContractCache(schedule.contractId);

    // Add audit log entry
    addAuditEntry({
      contractId: schedule.contractId,
      action: "vesting_schedule_cancelled",
      user: cancelledBy,
      details: {
        scheduleId: parseInt(scheduleId),
        reason,
      },
      category: "admin_action",
      severity: "warning",
    });

    res.json({
      success: true,
      message: "Vesting schedule cancelled",
    });
  } catch (err) {
    logger.error("Failed to cancel vesting schedule", { error: err.message });
    if (err.message.includes("not found") || err.message.includes("already cancelled")) {
      return sendError(res, 404, "not_found", err.message);
    }
    return sendError(res, 500, "server_error", "Failed to cancel vesting schedule");
  }
});

/**
 * DELETE /api/v1/vesting/:scheduleId
 * Cancel a vesting schedule (owner or admin)
 */
router.delete("/vesting/:scheduleId", attachRole, requireRole("operator"), (req, res) => {
  try {
    const { scheduleId } = req.params;
    const { reason } = req.body;
    const cancelledBy = req.user?.walletAddress || "admin";

    // #1545: Ownership check must happen before any database mutation.
    const schedule = getVestingSchedule(parseInt(scheduleId));
    if (!authorizeScheduleMutation(req, res, schedule)) return;

    cancelVestingSchedule(parseInt(scheduleId), cancelledBy, reason || "Cancelled by owner");

    // #1544: Invalidate cached contract data synchronously after mutation.
    invalidateContractCache(schedule.contractId);

    // Add audit log entry
    addAuditEntry({
      contractId: schedule.contractId,
      action: "vesting_schedule_cancelled",
      user: cancelledBy,
      details: {
        scheduleId: parseInt(scheduleId),
        reason,
      },
      category: "admin_action",
      severity: "warning",
    });

    res.json({
      success: true,
      message: "Vesting schedule cancelled",
    });
  } catch (err) {
    logger.error("Failed to cancel vesting schedule", { error: err.message });
    if (err.message.includes("not found") || err.message.includes("already cancelled")) {
      return sendError(res, 404, "not_found", err.message);
    }
    return sendError(res, 500, "server_error", "Failed to cancel vesting schedule");
  }
});

export const vestingRouter = router;
