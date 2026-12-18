import { retryBuildTx } from "../stellar.js";
import { recordTransaction, addAuditLog } from "../database/index.js";
import { startSpan } from "../tracing.js";
import logger from "../logger.js";

/**
 * Shared transaction-building helper used by initialize, distribute, and
 * similar routes. Performs four steps:
 *   1. Validate required inputs.
 *   2. Build the unsigned transaction XDR (single `retryBuildTx` call).
 *   3. Record the transaction in the database for the audit trail.
 *   4. Log the audit event and return `{ xdr, transactionId }`.
 *
 * Inputs:
 *   - contractId: non-empty string identifying the contract.
 *   - walletAddress: non-empty string of the wallet that will sign.
 *   - transactionType: non-empty string (e.g. "initialize", "distribute").
 *   - scvlArgs: array of contract arguments (may be empty, must be an array).
 *   - auditAction: non-empty string describing the audit action.
 *   - auditMetadata: optional object merged into the audit log entry.
 *   - transactionMetadata: optional object stored with the transaction record.
 *
 * Error behavior:
 *   - Invalid/missing inputs throw a `TypeError` before any RPC or DB work.
 *   - Any failure during XDR building, DB recording, or audit logging is
 *     logged at WARN level with context (transactionType, contractId,
 *     walletAddress, durationMs, status, error) and then re-thrown so the
 *     caller can respond with an error.
 *
 * Also emits structured lifecycle logs (#745) so a distribution or
 * initialization can be traced end-to-end: "started" before the DB record is
 * written, "succeeded" once the XDR is built and recorded, and "failed" if
 * any step throws. There is no "submitted"/"confirmed" step here — this
 * handler only builds XDR for the frontend to sign and submit directly to the
 * network; the backend never observes the signed submission or its on-chain
 * confirmation.
 *
 * The XDR is built exactly once: `retryBuildTx` already retries transient
 * RPC failures internally (exponential backoff, transient errors only).
 */
export async function buildAndRecordTransaction({
  contractId,
  walletAddress,
  transactionType,
  scvlArgs,
  auditAction,
  auditMetadata,
  transactionMetadata = {},
} = {}) {
  const startedAt = Date.now();

  // --- Input validation (before any RPC or DB work) ---
  const requiredStrings = {
    contractId,
    walletAddress,
    transactionType,
    auditAction,
  };
  for (const [name, value] of Object.entries(requiredStrings)) {
    if (typeof value !== "string" || value.trim() === "") {
      throw new TypeError(
        `buildAndRecordTransaction: "${name}" must be a non-empty string`
      );
    }
  }
  if (!Array.isArray(scvlArgs)) {
    throw new TypeError(
      'buildAndRecordTransaction: "scvlArgs" must be an array'
    );
  }
  if (
    auditMetadata !== undefined &&
    (auditMetadata === null || typeof auditMetadata !== "object")
  ) {
    throw new TypeError(
      'buildAndRecordTransaction: "auditMetadata" must be an object'
    );
  }
  if (
    transactionMetadata === null ||
    typeof transactionMetadata !== "object" ||
    Array.isArray(transactionMetadata)
  ) {
    throw new TypeError(
      'buildAndRecordTransaction: "transactionMetadata" must be an object'
    );
  }

  logger.info("transaction build started", {
    transactionType,
    contractId,
    walletAddress,
  });

  try {
    // Build the transaction XDR (instrumented span for RPC call latency).
    // This is the ONLY build call — `retryBuildTx` handles transient RPC
    // failures internally with exponential backoff. (A previous revision
    // called `retryBuildTx` a second time here, discarding the first XDR and
    // needlessly consuming a fresh sequence number per request.)
    const txXdr = await startSpan(
      `rpc.${transactionType}`,
      {
        "contract.id": contractId,
        "wallet.address": walletAddress,
        "operation.type": transactionType,
      },
      () => retryBuildTx(walletAddress, contractId, transactionType, scvlArgs)
    );

    // Record transaction in database for audit trail
    const transactionId = recordTransaction(
      contractId,
      transactionType,
      walletAddress,
      transactionMetadata
    );

    // Log the audit event
    addAuditLog(contractId, auditAction, walletAddress, {
      transactionId,
      ...auditMetadata,
    });

    logger.info("transaction build succeeded", {
      transactionType,
      contractId,
      walletAddress,
      transactionId,
      durationMs: Date.now() - startedAt,
    });

    return { xdr: txXdr, transactionId };
  } catch (err) {
    logger.warn("transaction build failed", {
      transactionType,
      contractId,
      walletAddress,
      durationMs: Date.now() - startedAt,
      status: err?.status,
      error: err?.message ?? String(err),
    });
    throw err;
  }
}
