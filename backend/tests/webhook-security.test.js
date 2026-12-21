import { describe, expect, test } from "@jest/globals";
import crypto from "crypto";
import { verifyTimestampedWebhook } from "../src/utils/webhook-security.js";

const secret = "test-webhook-secret";
const now = 1_700_000_000_000;
const timestamp = String(now);
const rawBody = '{"type":"payment.updated"}';
const signature = crypto
  .createHmac("sha256", secret)
  .update(`${timestamp}.${rawBody}`)
  .digest("hex");

describe("verifyTimestampedWebhook", () => {
  test("accepts a valid HMAC and a timestamp within the replay window", () => {
    expect(
      verifyTimestampedWebhook({ rawBody, signature, timestamp, secret, now })
    ).toEqual({ ok: true });
  });

  test("rejects missing secrets, invalid signatures, and expired timestamps", () => {
    expect(verifyTimestampedWebhook({ rawBody, signature, timestamp, now }).reason).toBe(
      "secret_not_configured"
    );
    expect(
      verifyTimestampedWebhook({ rawBody, signature: "0".repeat(64), timestamp, secret, now })
        .reason
    ).toBe("invalid_signature");
    expect(
      verifyTimestampedWebhook({ rawBody, signature, timestamp, secret, now: now + 5 * 60_000 + 1 })
        .reason
    ).toBe("timestamp_expired");
  });

  test("requires an allowlisted source when one is configured", () => {
    expect(
      verifyTimestampedWebhook({
        rawBody,
        signature,
        timestamp,
        secret,
        now,
        ip: "203.0.113.9",
        allowedIps: "203.0.113.10, 192.0.2.5",
      }).reason
    ).toBe("source_not_allowed");
    expect(
      verifyTimestampedWebhook({
        rawBody,
        signature,
        timestamp,
        secret,
        now,
        ip: "203.0.113.10",
        allowedIps: "203.0.113.10, 192.0.2.5",
      })
    ).toEqual({ ok: true });
  });
});
