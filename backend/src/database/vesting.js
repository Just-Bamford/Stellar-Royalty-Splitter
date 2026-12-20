import { db, countWrite } from "./core.js";
import logger from "../logger.js";
import { parseUtcMs, toUtcIso, nowUtcIso } from "../time.js";

// Vesting shares the main connection (#1608): a second connection to the same
// file could interleave its read-modify-write with this one. All times are
// stored and compared as UTC (#1606).

/** Error raised when a release loses a race or exceeds what has vested. */
export class VestingReleaseError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "VestingReleaseError";
    this.code = code;
  }
}

/**
 * #983: Time-locked vesting contracts for team incentives
 */

/**
 * Create a new vesting schedule
 * @param {object} params - Vesting parameters
 * @returns {number} Schedule ID
 */
export function createVestingSchedule({
  contractId,
  beneficiary,
  totalAmount,
  tokenAddress,
  startTime,
  cliffDuration, // in seconds
  vestingDuration, // in seconds
  createdBy,
}) {
  const stmt = db.prepare(`
    INSERT INTO vesting_schedules 
    (contractId, beneficiary, totalAmount, tokenAddress, startTime, cliffDuration, vestingDuration, releasedAmount, createdBy, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // Store the start as ISO 8601 UTC. A start without an explicit offset is
  // UTC, so the release schedule never depends on the server's time zone.
  const startTimeUtc = toUtcIso(startTime);
  if (!startTimeUtc) {
    throw new Error(`Invalid vesting startTime: ${startTime}`);
  }

  const now = nowUtcIso();
  const result = stmt.run(
    contractId,
    beneficiary,
    totalAmount,
    tokenAddress,
    startTimeUtc,
    cliffDuration,
    vestingDuration,
    "0",
    createdBy,
    now
  );

  countWrite();
  logger.info("Vesting schedule created", { scheduleId: result.lastInsertRowid, beneficiary, totalAmount });

  return result.lastInsertRowid;
}

/**
 * Calculate vested amount at a given time
 * @param {number} scheduleId - Schedule ID
 * @param {string} currentTime - ISO timestamp (defaults to now)
 * @returns {object} { vestedAmount, releasableAmount }
 */
export function calculateVestedAmount(scheduleId, currentTime = nowUtcIso()) {
  const schedule = db
    .prepare(`SELECT * FROM vesting_schedules WHERE id = ?`)
    .get(scheduleId);

  if (!schedule) {
    throw new Error(`Vesting schedule ${scheduleId} not found`);
  }

  return computeVesting(schedule, currentTime);
}

/**
 * Pure vesting maths for a schedule row, all in UTC epoch milliseconds.
 * Exported for tests.
 */
export function computeVesting(schedule, currentTime = nowUtcIso()) {
  const startTimestamp = parseUtcMs(schedule.startTime);
  const currentTimestamp = parseUtcMs(currentTime);
  if (startTimestamp === null || currentTimestamp === null) {
    throw new Error(`Invalid vesting time (startTime=${schedule.startTime}, currentTime=${currentTime})`);
  }
  const cliffEnd = startTimestamp + schedule.cliffDuration * 1000;
  const vestingEnd = startTimestamp + schedule.vestingDuration * 1000;

  // Before cliff: nothing vested
  if (currentTimestamp < cliffEnd) {
    return {
      vestedAmount: "0",
      releasableAmount: "0",
      status: "cliff",
    };
  }

  const totalAmount = BigInt(schedule.totalAmount);
  const releasedAmount = BigInt(schedule.releasedAmount);

  // After cliff but before full vesting: linear unlock
  if (currentTimestamp < vestingEnd) {
    const timeElapsed = currentTimestamp - startTimestamp;
    const vestingDuration = schedule.vestingDuration * 1000;
    const vestedAmount = (totalAmount * BigInt(timeElapsed)) / BigInt(vestingDuration);
    const releasableAmount = vestedAmount - releasedAmount;

    return {
      vestedAmount: vestedAmount.toString(),
      releasableAmount: releasableAmount > 0n ? releasableAmount.toString() : "0",
      status: "vesting",
    };
  }

  // Fully vested
  const releasableAmount = totalAmount - releasedAmount;

  return {
    vestedAmount: totalAmount.toString(),
    releasableAmount: releasableAmount > 0n ? releasableAmount.toString() : "0",
    status: "fully_vested",
  };
}

/**
 * Release vested tokens
 */
export function releaseVestedTokens(scheduleId, amount, txHash, currentTime = nowUtcIso()) {
  if (BigInt(amount) <= 0n) {
    throw new VestingReleaseError(`Release amount must be positive (got ${amount})`, "invalid_amount");
  }

  // Read, check and write in one IMMEDIATE transaction so two concurrent
  // releases cannot both pass the "releasable" check against the same
  // releasedAmount (#1608). The UPDATE also compares the releasedAmount that
  // was read, so a writer on another connection makes this one fail rather
  // than silently over-release.
  const release = db.transaction(() => {
    const schedule = db
      .prepare(`SELECT * FROM vesting_schedules WHERE id = ?`)
      .get(scheduleId);

    if (!schedule) {
      throw new Error(`Vesting schedule ${scheduleId} not found`);
    }
    if (schedule.status && schedule.status !== "active") {
      throw new VestingReleaseError(
        `Vesting schedule ${scheduleId} is ${schedule.status}`,
        "schedule_inactive"
      );
    }

    // One release per on-chain transaction: a retried or replayed request
    // with the same txHash must not move tokens twice.
    if (txHash) {
      const existing = db
        .prepare(`SELECT id FROM vesting_releases WHERE scheduleId = ? AND txHash = ?`)
        .get(scheduleId, txHash);
      if (existing) {
        throw new VestingReleaseError(
          `Transaction ${txHash} was already recorded as a release for schedule ${scheduleId}`,
          "duplicate_release"
        );
      }
    }

    const { releasableAmount } = computeVesting(schedule, currentTime);

    if (BigInt(amount) > BigInt(releasableAmount)) {
      throw new VestingReleaseError(
        `Cannot release ${amount}: only ${releasableAmount} is available (already released: ${schedule.releasedAmount})`,
        "insufficient_vested"
      );
    }

    const newReleasedAmount = (BigInt(schedule.releasedAmount) + BigInt(amount)).toString();
    const updated = db
      .prepare(
        `UPDATE vesting_schedules SET releasedAmount = ? WHERE id = ? AND releasedAmount = ?`
      )
      .run(newReleasedAmount, scheduleId, schedule.releasedAmount);

    if (updated.changes !== 1) {
      throw new VestingReleaseError(
        `Vesting schedule ${scheduleId} was changed by a concurrent release; retry`,
        "concurrent_release"
      );
    }

    const releasedAt = nowUtcIso();
    db.prepare(`INSERT INTO vesting_releases (scheduleId, amount, releasedAt, txHash) VALUES (?, ?, ?, ?)`).run(
      scheduleId,
      amount,
      releasedAt,
      txHash
    );

    return {
      scheduleId,
      amount,
      newReleasedAmount,
      releasedAt,
      remaining: (BigInt(schedule.totalAmount) - BigInt(newReleasedAmount)).toString(),
    };
  });

  const result = release.immediate();
  countWrite();
  logger.info("Vesting tokens released", { scheduleId, amount, txHash });
  return result;
}

/**
 * Get vesting schedule by ID
 */
export function getVestingSchedule(scheduleId) {
  return db.prepare(`SELECT * FROM vesting_schedules WHERE id = ?`).get(scheduleId);
}

/**
 * Get all vesting schedules for a beneficiary
 */
export function getVestingSchedulesByBeneficiary(beneficiary) {
  return db
    .prepare(`SELECT * FROM vesting_schedules WHERE beneficiary = ? ORDER BY createdAt DESC`)
    .all(beneficiary);
}

/**
 * Get all vesting schedules for a contract
 */
export function getVestingSchedulesByContract(contractId) {
  return db
    .prepare(`SELECT * FROM vesting_schedules WHERE contractId = ? ORDER BY createdAt DESC`)
    .all(contractId);
}

/**
 * Get release history for a schedule
 */
export function getVestingReleaseHistory(scheduleId) {
  return db
    .prepare(`SELECT * FROM vesting_releases WHERE scheduleId = ? ORDER BY releasedAt DESC`)
    .all(scheduleId);
}

/**
 * Get all schedules that have releasable tokens
 */
export function getSchedulesWithReleasableTokens() {
  const now = nowUtcIso();
  const allSchedules = db.prepare(`SELECT id FROM vesting_schedules`).all();

  return allSchedules
    .map((s) => {
      const calc = calculateVestedAmount(s.id, now);
      if (BigInt(calc.releasableAmount) > 0n) {
        return {
          ...getVestingSchedule(s.id),
          ...calc,
        };
      }
      return null;
    })
    .filter(Boolean);
}

/**
 * Cancel a vesting schedule (admin only)
 */
export function cancelVestingSchedule(scheduleId, cancelledBy, reason) {
  const stmt = db.prepare(`
    UPDATE vesting_schedules
    SET status = 'cancelled', cancelledBy = ?, cancelledAt = ?, cancellationReason = ?
    WHERE id = ? AND status = 'active'
  `);

  const now = nowUtcIso();
  const result = stmt.run(cancelledBy, now, reason, scheduleId);
  countWrite();

  if (result.changes === 0) {
    throw new Error(`Vesting schedule ${scheduleId} not found or already cancelled`);
  }

  logger.info("Vesting schedule cancelled", { scheduleId, cancelledBy, reason });
}

/**
 * Get vesting statistics for a beneficiary
 */
export function getVestingStatistics(beneficiary) {
  const schedules = getVestingSchedulesByBeneficiary(beneficiary);
  const now = nowUtcIso();

  let totalVested = 0n;
  let totalReleasable = 0n;
  let totalReleased = 0n;
  let totalLocked = 0n;

  schedules.forEach((schedule) => {
    if (schedule.status !== "active") return;

    const { vestedAmount, releasableAmount } = calculateVestedAmount(schedule.id, now);
    totalVested += BigInt(vestedAmount);
    totalReleasable += BigInt(releasableAmount);
    totalReleased += BigInt(schedule.releasedAmount);
    totalLocked += BigInt(schedule.totalAmount) - BigInt(vestedAmount);
  });

  return {
    activeSchedules: schedules.filter((s) => s.status === "active").length,
    totalSchedules: schedules.length,
    totalVested: totalVested.toString(),
    totalReleasable: totalReleasable.toString(),
    totalReleased: totalReleased.toString(),
    totalLocked: totalLocked.toString(),
  };
}
