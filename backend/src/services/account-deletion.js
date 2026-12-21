/**
 * Account deletion service (#1634).
 *
 * Flow:
 *   1. DELETE /api/v1/accounts/me        password + optional reason
 *        -> creates a deletion request whose confirmation window is 24 hours.
 *   2. GET  /api/v1/accounts/me/export   the account holder downloads their data.
 *   3. POST /api/v1/accounts/me/deletion/confirm   password again, inside the window
 *        -> deletes the account data, writes the audit entry and makes it irreversible.
 *
 * Every password check happens here, on the server. The client is never
 * trusted to say whether a password matched. Passwords are hashed with scrypt
 * and compared in constant time.
 */

import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "crypto";
import { promisify } from "util";

const scrypt = promisify(scryptCb);

export const DELETION_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 256;
export const MAX_REASON_LENGTH = 500;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keylen: 64 };

export class AccountError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "AccountError";
    this.status = status;
    this.code = code;
  }
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, SCRYPT_PARAMS.keylen, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
  });
  return `scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export async function verifyPassword(password, stored) {
  if (typeof password !== "string" || typeof stored !== "string") return false;
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, N, r, p, saltHex, hashHex] = parts;
  const expected = Buffer.from(hashHex, "hex");
  const derived = await scrypt(password, Buffer.from(saltHex, "hex"), expected.length, {
    N: Number(N),
    r: Number(r),
    p: Number(p),
  });
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

export function validateNewPassword(password) {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    throw new AccountError(
      400,
      "weak_password",
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters`
    );
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw new AccountError(400, "weak_password", "Password is too long");
  }
}

/**
 * @param {object} deps
 * @param {object} deps.repo   persistence functions (see src/database/account-deletion.js)
 * @param {() => number} [deps.now]
 */
export function createAccountService({ repo, now = () => Date.now() }) {
  async function loadAccount(userId) {
    const account = repo.getAccountById(userId);
    if (!account || !account.active) {
      throw new AccountError(401, "account_not_found", "Account not found");
    }
    return account;
  }

  async function requirePassword(account, password) {
    if (!account.passwordHash) {
      throw new AccountError(
        409,
        "password_not_set",
        "Set an account password (PUT /api/v1/accounts/me/password) before deleting the account"
      );
    }
    if (typeof password !== "string" || password.length === 0) {
      throw new AccountError(400, "password_required", "password is required");
    }
    const ok = await verifyPassword(password, account.passwordHash);
    if (!ok) throw new AccountError(403, "invalid_password", "Password is incorrect");
  }

  function normaliseReason(reason) {
    if (reason === undefined || reason === null || reason === "") return null;
    if (typeof reason !== "string" || reason.length > MAX_REASON_LENGTH) {
      throw new AccountError(400, "invalid_reason", `reason must be a string of at most ${MAX_REASON_LENGTH} characters`);
    }
    return reason.trim();
  }

  return {
    async setPassword(userId, { newPassword, currentPassword } = {}) {
      const account = await loadAccount(userId);
      validateNewPassword(newPassword);
      if (account.passwordHash) {
        // Changing an existing password needs the current one, so a stolen API key alone cannot reset it.
        await requirePassword(account, currentPassword);
      }
      repo.setAccountPasswordHash(userId, await hashPassword(newPassword));
      return { status: "password_set" };
    },

    async requestDeletion(userId, { password, reason } = {}) {
      const account = await loadAccount(userId);
      await requirePassword(account, password);
      const cleanReason = normaliseReason(reason);

      const requestedAt = new Date(now());
      const expiresAt = new Date(now() + DELETION_WINDOW_MS);
      const requestId = repo.createDeletionRequest({
        userId,
        walletAddress: account.walletAddress,
        reason: cleanReason,
        requestedAt: requestedAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
      });
      return {
        requestId,
        status: "pending",
        requestedAt: requestedAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
        confirmWith: "POST /api/v1/accounts/me/deletion/confirm",
      };
    },

    async confirmDeletion(userId, { password } = {}) {
      const account = await loadAccount(userId);
      await requirePassword(account, password);

      const request = repo.findPendingDeletionRequest(userId);
      if (!request) {
        throw new AccountError(409, "no_pending_deletion", "No deletion request is pending");
      }
      if (Date.parse(request.expiresAt) <= now()) {
        repo.markDeletionRequestExpired(request.id);
        throw new AccountError(
          410,
          "deletion_window_expired",
          "The 24-hour confirmation window has closed. Request deletion again."
        );
      }

      const at = new Date(now()).toISOString();
      const audit = repo.deleteAccountData({
        requestId: request.id,
        userId,
        walletAddress: account.walletAddress,
        reason: request.reason,
        at,
      });
      return { status: "deleted", requestId: request.id, deletedAt: at, auditTimestamp: audit.timestamp };
    },

    async exportAccount(userId) {
      const account = await loadAccount(userId);
      return {
        exportedAt: new Date(now()).toISOString(),
        ...repo.exportAccountRecords(userId, account.walletAddress),
      };
    },
  };
}
