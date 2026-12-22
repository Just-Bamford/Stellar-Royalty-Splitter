/**
 * Extra confirmation for sensitive operations (#1630): confirmation flow,
 * expiry and bypass attempts.
 *
 * Uses the real better-sqlite3 binding (loaded by path, bypassing the global
 * no-op mock) so the single-use guarantee is exercised against real SQL.
 */
import { describe, test, expect, beforeEach, jest } from "@jest/globals";
import { createRequire } from "module";
import path from "path";
import express from "express";
import request from "supertest";

import {
  CONFIRMATION_TTL_MS,
  SensitiveConfirmationService,
  hashToken,
  requireSensitiveConfirmation,
  setSensitiveConfirmationService,
  stroopsToUsd,
  thresholdFromEnv,
} from "../src/services/sensitive-confirmation.js";
import { confirmationsRouter } from "../src/routes/confirmations.js";

const require = createRequire(import.meta.url);

/**
 * An in-memory SQLite database. Prefers the real better-sqlite3 binding; falls
 * back to Node's built-in node:sqlite (same prepare/run/get/exec surface) on
 * Node versions better-sqlite3 has no native build for.
 */
async function openMemoryDb() {
  try {
    const Database = require(path.resolve("node_modules/better-sqlite3/lib/index.js"));
    return new Database(":memory:");
  } catch {
    const { DatabaseSync } = await import("node:sqlite");
    return new DatabaseSync(":memory:");
  }
}

const WALLET = "GABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVW";
const CONTRACT = "CABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVW";
const EMAIL = "owner@example.com";

let clock;
let sent;
let audited;
let db;
let svc;
let app;

/** Pulls the token out of the last emailed link. */
function emailedToken() {
  const match = sent.at(-1).text.match(/confirmations\/([0-9a-f-]{36})\/confirm/);
  return match[1];
}

beforeEach(async () => {
  clock = 1_700_000_000_000;
  sent = [];
  audited = [];
  db = await openMemoryDb();
  svc = new SensitiveConfirmationService({
    db,
    now: () => clock,
    baseUrl: "https://api.example.com",
    sendEmail: jest.fn(async (msg) => {
      sent.push(msg);
      return { sent: true };
    }),
    audit: (entry) => audited.push(entry),
  });
  setSensitiveConfirmationService(svc);

  app = express();
  app.use(express.json());
  app.use("/api/v1/confirmations", confirmationsRouter);
  const handler = (req, res) => res.json({ ok: true, confirmationId: req.sensitiveConfirmation?.confirmationId ?? null });
  app.post(
    "/pay",
    requireSensitiveConfirmation({
      operation: "distribute",
      amountUsd: (req) => (req.body.amount === undefined ? null : Number(req.body.amount)),
      actor: (req) => req.body.walletAddress,
      contractId: (req) => req.body.contractId,
      threshold: () => 100,
    }),
    handler,
  );
  app.post(
    "/upgrade",
    requireSensitiveConfirmation({
      operation: "contract_upgrade",
      always: true,
      actor: (req) => req.body.walletAddress,
      contractId: (req) => req.body.contractId,
    }),
    handler,
  );
});

const payBody = (amount = 250) => ({ contractId: CONTRACT, walletAddress: WALLET, amount });

async function startAndConfirm(body = payBody()) {
  const first = await request(app).post("/pay").set("X-Confirmation-Email", EMAIL).send(body);
  expect(first.status).toBe(403);
  const token = emailedToken();
  const confirmed = await request(app).get(`/api/v1/confirmations/${token}/confirm`);
  expect(confirmed.status).toBe(200);
  return token;
}

describe("threshold", () => {
  test("payments at or below the threshold go straight through", async () => {
    const res = await request(app).post("/pay").send(payBody(100));
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(0);
  });

  test("defaults to $100 and is configurable", () => {
    expect(thresholdFromEnv({})).toBe(100);
    expect(thresholdFromEnv({ SENSITIVE_OPERATION_THRESHOLD_USD: "500" })).toBe(500);
    expect(thresholdFromEnv({ SENSITIVE_OPERATION_THRESHOLD_USD: "nonsense" })).toBe(100);
  });
});

describe("valuing a distribution", () => {
  test("converts stroops to USD at the current XLM price", async () => {
    const price = async () => ({ ok: true, rate: 0.5 });
    expect(await stroopsToUsd("2000000000", price)).toBe(100); // 200 XLM
    expect(await stroopsToUsd(2_010_000_000, price)).toBe(100.5);
  });

  test("no amount means nothing to value", async () => {
    expect(await stroopsToUsd(undefined, async () => ({ ok: true, rate: 1 }))).toBeNull();
  });

  test("an unavailable price fails closed", async () => {
    expect(await stroopsToUsd("1", async () => ({ ok: false, reason: "down" }))).toBe(Infinity);
    expect(
      await stroopsToUsd("1", async () => {
        throw new Error("network");
      }),
    ).toBe(Infinity);
  });

  test("an unknown value requires confirmation", async () => {
    const gated = express();
    gated.use(express.json());
    gated.post(
      "/pay",
      requireSensitiveConfirmation({
        operation: "distribute",
        amountUsd: () => Infinity,
        actor: (req) => req.body.walletAddress,
        threshold: () => 100,
      }),
      (_req, res) => res.json({ ok: true }),
    );
    const res = await request(gated).post("/pay").set("X-Confirmation-Email", EMAIL).send(payBody());
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("confirmation_required");
    expect(sent[0].text).not.toContain("Amount (USD)");
  });
});

describe("confirmation flow", () => {
  test("a payment over $100 returns 403 and emails a confirmation link with the details", async () => {
    const res = await request(app).post("/pay").set("X-Confirmation-Email", EMAIL).send(payBody(250));
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("confirmation_required");
    expect(res.body.expiresAt).toBe(new Date(clock + CONFIRMATION_TTL_MS).toISOString());
    // The token only travels by email, never in the response.
    expect(JSON.stringify(res.body)).not.toContain(emailedToken());

    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(EMAIL);
    expect(sent[0].text).toContain("Operation: distribute");
    expect(sent[0].text).toContain(`Wallet: ${WALLET}`);
    expect(sent[0].text).toContain("Amount (USD): 250");
    expect(sent[0].text).toContain("15 minutes");
    expect(sent[0].html).toContain("https://api.example.com/api/v1/confirmations/");
  });

  test("stores only a hash of the token", async () => {
    await request(app).post("/pay").set("X-Confirmation-Email", EMAIL).send(payBody());
    const token = emailedToken();
    const row = db.prepare("SELECT * FROM sensitive_operation_confirmations").get();
    expect(row.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.status).toBe("pending");
  });

  test("after confirming, the repeated request succeeds once", async () => {
    const token = await startAndConfirm();
    const ok = await request(app).post("/pay").set("X-Confirmation-Token", token).send(payBody());
    expect(ok.status).toBe(200);
    expect(ok.body.confirmationId).toEqual(expect.any(String));

    const replay = await request(app).post("/pay").set("X-Confirmation-Token", token).send(payBody());
    expect(replay.status).toBe(403);
    expect(replay.body.error).toBe("confirmation_used");
  });

  test("API clients can confirm with POST", async () => {
    await request(app).post("/pay").set("X-Confirmation-Email", EMAIL).send(payBody());
    const res = await request(app).post(`/api/v1/confirmations/${emailedToken()}/confirm`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ confirmed: true, operation: "distribute" });
  });

  test("contract upgrades always need confirmation", async () => {
    const res = await request(app).post("/upgrade").set("X-Confirmation-Email", EMAIL).send({ contractId: CONTRACT, walletAddress: WALLET });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("confirmation_required");
  });

  test("the audit trail records request, confirmation and use", async () => {
    const token = await startAndConfirm();
    await request(app).post("/pay").set("X-Confirmation-Token", token).send(payBody());
    expect(audited.map((e) => e.eventType)).toEqual([
      "sensitive_operation_confirmation_requested",
      "sensitive_operation_confirmed",
      "sensitive_operation_confirmation_used",
    ]);
    expect(audited.every((e) => e.actor === WALLET && e.contractId === CONTRACT)).toBe(true);
  });
});

describe("expiry", () => {
  test("the link stops working after 15 minutes", async () => {
    await request(app).post("/pay").set("X-Confirmation-Email", EMAIL).send(payBody());
    clock += CONFIRMATION_TTL_MS;
    const res = await request(app).post(`/api/v1/confirmations/${emailedToken()}/confirm`);
    expect(res.status).toBe(410);
    expect(res.body.error).toBe("confirmation_expired");
  });

  test("a confirmed token cannot be used after it expires", async () => {
    const token = await startAndConfirm();
    clock += CONFIRMATION_TTL_MS + 1;
    const res = await request(app).post("/pay").set("X-Confirmation-Token", token).send(payBody());
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("confirmation_expired");
  });

  test("purgeExpired removes old records", async () => {
    await request(app).post("/pay").set("X-Confirmation-Email", EMAIL).send(payBody());
    clock += CONFIRMATION_TTL_MS + 25 * 60 * 60 * 1000;
    expect(svc.purgeExpired()).toBe(1);
  });
});

describe("bypass attempts", () => {
  test("no email address: refused, nothing executed", async () => {
    const res = await request(app).post("/pay").send(payBody());
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("confirmation_email_required");
    expect(sent).toHaveLength(0);
  });

  test("an invented token is refused", async () => {
    const res = await request(app)
      .post("/pay")
      .set("X-Confirmation-Token", "123e4567-e89b-42d3-a456-426614174000")
      .send(payBody());
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("confirmation_invalid");
  });

  test("a garbage token is refused", async () => {
    const res = await request(app).post("/pay").set("X-Confirmation-Token", "' OR 1=1 --").send(payBody());
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("confirmation_invalid");
  });

  test("a token that was never confirmed is refused", async () => {
    await request(app).post("/pay").set("X-Confirmation-Email", EMAIL).send(payBody());
    const res = await request(app).post("/pay").set("X-Confirmation-Token", emailedToken()).send(payBody());
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("confirmation_pending");
  });

  test("a token cannot be reused for a different amount", async () => {
    const token = await startAndConfirm(payBody(250));
    const res = await request(app).post("/pay").set("X-Confirmation-Token", token).send(payBody(9999));
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("confirmation_mismatch");
  });

  test("a token cannot be used by another wallet or for another operation", async () => {
    const token = await startAndConfirm();
    const otherWallet = await request(app)
      .post("/pay")
      .set("X-Confirmation-Token", token)
      .send({ ...payBody(), walletAddress: WALLET.replace("GAB", "GZZ") });
    expect(otherWallet.body.error).toBe("confirmation_mismatch");

    const otherOp = await request(app).post("/upgrade").set("X-Confirmation-Token", token).send(payBody());
    expect(otherOp.status).toBe(403);
    expect(otherOp.body.error).toBe("confirmation_mismatch");
  });

  test("the link can only be confirmed once", async () => {
    const token = await startAndConfirm();
    const again = await request(app).post(`/api/v1/confirmations/${token}/confirm`);
    expect(again.status).toBe(409);
  });

  test("rejections are audited", async () => {
    await request(app).post("/pay").set("X-Confirmation-Token", "123e4567-e89b-42d3-a456-426614174000").send(payBody());
    expect(audited.at(-1)).toMatchObject({
      eventType: "sensitive_operation_confirmation_rejected",
      payload: { reason: "confirmation_invalid", operation: "distribute" },
    });
  });

  test("an email failure does not let the request through", async () => {
    svc.sendEmail = jest.fn(async () => {
      throw new Error("SMTP down");
    });
    const res = await request(app).post("/pay").set("X-Confirmation-Email", EMAIL).send(payBody());
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("confirmation_email_failed");
  });
});
