/**
 * Extra confirmation for sensitive operations (#1630).
 *
 * High-value payments and contract upgrades are not carried out on the first
 * request. Instead the backend:
 *
 *   1. records a pending confirmation (a random UUID token, stored only as a
 *      SHA-256 hash, valid for 15 minutes) bound to the operation, the
 *      wallet, the contract and a hash of the request payload;
 *   2. emails a link carrying the token, with the operation details, to the
 *      address given in the `X-Confirmation-Email` header;
 *   3. answers 403 `confirmation_required`.
 *
 * Opening the link marks the confirmation as confirmed. The client then
 * repeats the original request with the token in `X-Confirmation-Token`.
 * The token is accepted once, only while unexpired, and only for the exact
 * operation, wallet, contract and payload it was issued for; anything else is
 * answered with 403. Every step is written to the immutable audit trail.
 *
 * The token never appears in an API response: it only reaches the user
 * through the email, so the confirmation proves access to that inbox rather
 * than being a checkbox the client can tick by itself.
 */

import crypto from "crypto";
import { sendEmail as defaultSendEmail } from "../email/email-service.js";
import { recordAuditEvent } from "./audit-trail.js";
import { getXlmUsdPrice } from "./price-oracle.js";
import logger from "../logger.js";

export const CONFIRMATION_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_SENSITIVE_THRESHOLD_USD = 100;
export const CONFIRMATION_TOKEN_HEADER = "x-confirmation-token";
export const CONFIRMATION_EMAIL_HEADER = "x-confirmation-email";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Thrown by the service; `code` is the stable machine-readable reason. */
export class ConfirmationError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function thresholdFromEnv(env = process.env) {
  const parsed = Number(env.SENSITIVE_OPERATION_THRESHOLD_USD);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_SENSITIVE_THRESHOLD_USD;
}

const STROOPS_PER_XLM = 10_000_000;

/**
 * USD value of an amount given in stroops, at the current XLM/USD price.
 * Returns null when there is no amount, and Infinity when the price is
 * unavailable, so an unknown value fails closed (confirmation required).
 */
export async function stroopsToUsd(amountStroops, getPrice = getXlmUsdPrice) {
  if (amountStroops === undefined || amountStroops === null) return null;
  const stroops = Number(amountStroops);
  if (!Number.isFinite(stroops)) return Number.POSITIVE_INFINITY;
  try {
    const price = await getPrice();
    if (!price?.ok || !Number.isFinite(price.rate)) return Number.POSITIVE_INFINITY;
    return Math.round((stroops / STROOPS_PER_XLM) * price.rate * 100) / 100;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

/** Key-order-independent JSON, so the same payload always hashes the same. */
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function hashPayload(payload) {
  return crypto.createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS sensitive_operation_confirmations (
    id TEXT PRIMARY KEY,
    tokenHash TEXT NOT NULL UNIQUE,
    operation TEXT NOT NULL,
    actor TEXT NOT NULL,
    contractId TEXT,
    payloadHash TEXT NOT NULL,
    amountUsd REAL,
    email TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'confirmed', 'used')),
    createdAt INTEGER NOT NULL,
    expiresAt INTEGER NOT NULL,
    confirmedAt INTEGER,
    usedAt INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_sensitive_confirmations_expires
    ON sensitive_operation_confirmations (expiresAt);
`;

export class SensitiveConfirmationService {
  /**
   * @param {object} opts
   * @param {import("better-sqlite3").Database} opts.db
   * @param {Function} [opts.sendEmail]  ({ to, subject, html, text }) => Promise
   * @param {Function} [opts.audit]      ({ eventType, actor, contractId, payload }) => void
   * @param {Function} [opts.now]        () => epoch ms
   * @param {number}   [opts.ttlMs]
   * @param {string}   [opts.baseUrl]    public origin used in the emailed link
   */
  constructor({ db, sendEmail = defaultSendEmail, audit = recordAuditEvent, now = Date.now, ttlMs = CONFIRMATION_TTL_MS, baseUrl } = {}) {
    if (!db) throw new Error("SensitiveConfirmationService requires a db");
    this.db = db;
    this.sendEmail = sendEmail;
    this.audit = audit;
    this.now = now;
    this.ttlMs = ttlMs;
    this.baseUrl = (baseUrl ?? process.env.PUBLIC_API_URL ?? "http://localhost:3001").replace(/\/+$/, "");
    this.db.exec(SCHEMA);
  }

  confirmUrl(token) {
    return `${this.baseUrl}/api/v1/confirmations/${token}/confirm`;
  }

  /**
   * Starts a confirmation and emails the link.
   * @returns {Promise<{ confirmationId: string, expiresAt: string }>}
   */
  async request({ operation, actor, contractId = null, payload, amountUsd = null, email, details = {} }) {
    if (!email || !EMAIL_RE.test(email)) {
      throw new ConfirmationError(
        403,
        "confirmation_email_required",
        `This operation requires email confirmation: send the address to confirm with in the ${CONFIRMATION_EMAIL_HEADER} header`,
      );
    }
    const id = crypto.randomUUID();
    const token = crypto.randomUUID();
    const createdAt = this.now();
    const expiresAt = createdAt + this.ttlMs;

    this.db
      .prepare(
        `INSERT INTO sensitive_operation_confirmations
           (id, tokenHash, operation, actor, contractId, payloadHash, amountUsd, email, status, createdAt, expiresAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(id, hashToken(token), operation, actor, contractId, hashPayload(payload), amountUsd, email, createdAt, expiresAt);

    const link = this.confirmUrl(token);
    const minutes = Math.round(this.ttlMs / 60000);
    const rows = { Operation: operation, Wallet: actor, Contract: contractId ?? "n/a", ...details };
    if (amountUsd !== null && amountUsd !== undefined) rows["Amount (USD)"] = amountUsd;
    const text = [
      `A request to perform a sensitive operation needs your confirmation.`,
      "",
      ...Object.entries(rows).map(([k, v]) => `${k}: ${v}`),
      "",
      `Confirm it within ${minutes} minutes: ${link}`,
      "",
      "If you did not request this, ignore this email; nothing will happen.",
    ].join("\n");
    const html = `<p>A request to perform a sensitive operation needs your confirmation.</p>
<table>${Object.entries(rows)
      .map(([k, v]) => `<tr><th align="left">${escapeHtml(k)}</th><td>${escapeHtml(v)}</td></tr>`)
      .join("")}</table>
<p><a href="${escapeHtml(link)}">Confirm this operation</a> (valid for ${minutes} minutes).</p>
<p>If you did not request this, ignore this email; nothing will happen.</p>`;

    try {
      await this.sendEmail({ to: email, subject: `Confirm ${operation}`, html, text });
    } catch (err) {
      logger.error("Failed to send confirmation email", { event: "confirmation_email_failed", confirmationId: id, error: err.message });
      throw new ConfirmationError(503, "confirmation_email_failed", "Could not send the confirmation email; try again later");
    }

    this.audit({
      eventType: "sensitive_operation_confirmation_requested",
      actor,
      contractId,
      payload: { confirmationId: id, operation, amountUsd, expiresAt: new Date(expiresAt).toISOString() },
    });
    return { confirmationId: id, expiresAt: new Date(expiresAt).toISOString() };
  }

  #findByToken(token) {
    if (typeof token !== "string" || !UUID_RE.test(token)) return null;
    return this.db.prepare("SELECT * FROM sensitive_operation_confirmations WHERE tokenHash = ?").get(hashToken(token)) ?? null;
  }

  /** Called from the emailed link. */
  confirm(token) {
    const row = this.#findByToken(token);
    if (!row) throw new ConfirmationError(404, "confirmation_not_found", "Unknown confirmation link");
    if (row.status !== "pending") throw new ConfirmationError(409, "confirmation_already_confirmed", "This operation was already confirmed");
    const now = this.now();
    if (now >= row.expiresAt) throw new ConfirmationError(410, "confirmation_expired", "This confirmation link has expired");
    const changed = this.db
      .prepare("UPDATE sensitive_operation_confirmations SET status = 'confirmed', confirmedAt = ? WHERE id = ? AND status = 'pending'")
      .run(now, row.id).changes;
    if (changed !== 1) throw new ConfirmationError(409, "confirmation_already_confirmed", "This operation was already confirmed");
    this.audit({
      eventType: "sensitive_operation_confirmed",
      actor: row.actor,
      contractId: row.contractId,
      payload: { confirmationId: row.id, operation: row.operation },
    });
    return { confirmationId: row.id, operation: row.operation, expiresAt: new Date(row.expiresAt).toISOString() };
  }

  /**
   * Checks a token presented with the original request and spends it.
   * Throws a 403 ConfirmationError when it cannot be used.
   */
  consume(token, { operation, actor, contractId = null, payload }) {
    const reject = (code, message, row) => {
      this.audit({
        eventType: "sensitive_operation_confirmation_rejected",
        actor,
        contractId,
        payload: { operation, reason: code, confirmationId: row?.id ?? null },
      });
      return new ConfirmationError(403, code, message);
    };
    const row = this.#findByToken(token);
    if (!row) throw reject("confirmation_invalid", "Unknown confirmation token");
    if (row.status === "used") throw reject("confirmation_used", "This confirmation was already used", row);
    if (row.status !== "confirmed") throw reject("confirmation_pending", "Open the link in the confirmation email first", row);
    const now = this.now();
    if (now >= row.expiresAt) throw reject("confirmation_expired", "This confirmation has expired; request a new one", row);
    if (row.operation !== operation || row.actor !== actor || (row.contractId ?? null) !== (contractId ?? null) || row.payloadHash !== hashPayload(payload)) {
      throw reject("confirmation_mismatch", "This confirmation was issued for a different operation", row);
    }
    // Spend it atomically so two concurrent requests cannot both pass.
    const changed = this.db
      .prepare("UPDATE sensitive_operation_confirmations SET status = 'used', usedAt = ? WHERE id = ? AND status = 'confirmed'")
      .run(now, row.id).changes;
    if (changed !== 1) throw reject("confirmation_used", "This confirmation was already used", row);
    this.audit({
      eventType: "sensitive_operation_confirmation_used",
      actor,
      contractId,
      payload: { confirmationId: row.id, operation },
    });
    return { confirmationId: row.id };
  }

  /** Deletes records that expired more than a day ago. */
  purgeExpired() {
    return this.db.prepare("DELETE FROM sensitive_operation_confirmations WHERE expiresAt < ?").run(this.now() - 24 * 60 * 60 * 1000).changes;
  }
}

let service = null;

/** Lazily backed by the main application database, so importing never touches disk. */
export async function getSensitiveConfirmationService() {
  if (!service) {
    const { db } = await import("../database/core.js");
    service = new SensitiveConfirmationService({ db });
  }
  return service;
}

/** Swap the service — tests use an in-memory database. */
export function setSensitiveConfirmationService(next) {
  service = next;
}

/**
 * Express middleware that gates a route behind email confirmation.
 *
 * @param {object} opts
 * @param {string} opts.operation                 e.g. "distribute", "contract_upgrade"
 * @param {(req) => number|null|Promise<number|null>} [opts.amountUsd]
 *        value of the operation in USD; null when there is none, Infinity when it
 *        cannot be determined (treated as sensitive)
 * @param {boolean} [opts.always]                 confirm regardless of amount (upgrades)
 * @param {(req) => string} opts.actor
 * @param {(req) => string|null} [opts.contractId]
 * @param {(req) => object} [opts.details]        extra lines for the email
 * @param {() => number} [opts.threshold]         defaults to SENSITIVE_OPERATION_THRESHOLD_USD
 */
export function requireSensitiveConfirmation({
  operation,
  amountUsd = () => null,
  always = false,
  actor,
  contractId = () => null,
  details = () => ({}),
  threshold = () => thresholdFromEnv(),
}) {
  return async (req, res, next) => {
    try {
      const amount = await amountUsd(req);
      // Infinity (value unknown) counts as over the threshold; NaN never does.
      const sensitive = always || (typeof amount === "number" && amount > threshold());
      if (!sensitive) return next();

      const svc = await getSensitiveConfirmationService();
      const context = { operation, actor: actor(req), contractId: contractId(req), payload: req.body ?? {} };
      const token = req.get(CONFIRMATION_TOKEN_HEADER);

      if (token) {
        req.sensitiveConfirmation = svc.consume(token, context);
        return next();
      }

      const { confirmationId, expiresAt } = await svc.request({
        ...context,
        amountUsd: typeof amount === "number" && Number.isFinite(amount) ? amount : null,
        email: req.get(CONFIRMATION_EMAIL_HEADER),
        details: details(req),
      });
      return res.status(403).json({
        error: "confirmation_required",
        message: "A confirmation link has been emailed. Open it, then repeat this request with the token in the X-Confirmation-Token header.",
        confirmationId,
        expiresAt,
      });
    } catch (err) {
      if (err instanceof ConfirmationError) {
        return res.status(err.status).json({ error: err.code, message: err.message });
      }
      return next(err);
    }
  };
}
