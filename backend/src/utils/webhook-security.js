import crypto from "crypto";
import { isIP } from "net";

const DEFAULT_TOLERANCE_MS = 5 * 60 * 1000;

function normaliseIp(value) {
  return String(value ?? "").trim().replace(/^::ffff:/, "");
}

/**
 * Verify a timestamped HMAC-SHA256 webhook signature. The signed payload is
 * `${timestamp}.${rawBody}` so a replay cannot be made fresh by changing only
 * the timestamp header. Optional IP allowlists are comma-separated addresses.
 */
export function verifyTimestampedWebhook({
  rawBody,
  signature,
  timestamp,
  secret,
  ip,
  allowedIps = "",
  now = Date.now(),
  toleranceMs = DEFAULT_TOLERANCE_MS,
} = {}) {
  if (!secret) return { ok: false, reason: "secret_not_configured" };
  if (typeof timestamp !== "string" || !/^\d{10,13}$/.test(timestamp)) {
    return { ok: false, reason: "invalid_timestamp" };
  }

  const timestampValue = Number(timestamp) * (timestamp.length === 10 ? 1000 : 1);
  if (!Number.isSafeInteger(timestampValue) || Math.abs(now - timestampValue) > toleranceMs) {
    return { ok: false, reason: "timestamp_expired" };
  }

  const allowlist = String(allowedIps)
    .split(",")
    .map(normaliseIp)
    .filter(Boolean);
  if (allowlist.length > 0 && !allowlist.includes(normaliseIp(ip))) {
    return { ok: false, reason: "source_not_allowed" };
  }
  if (allowlist.some((address) => !isIP(address))) {
    return { ok: false, reason: "invalid_allowlist" };
  }

  const supplied = String(signature ?? "").replace(/^sha256=/i, "").toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(supplied)) return { ok: false, reason: "invalid_signature" };

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody ?? ""}`)
    .digest("hex");
  const suppliedBuffer = Buffer.from(supplied, "hex");
  const expectedBuffer = Buffer.from(expected, "hex");
  if (suppliedBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(suppliedBuffer, expectedBuffer)) {
    return { ok: false, reason: "invalid_signature" };
  }

  return { ok: true };
}
