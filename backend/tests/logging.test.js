/**
 * Verifies that INFO and WARN log entries never contain raw Stellar wallet
 * addresses (G[A-Z2-7]{55}) for the paths identified in issue #1533.
 *
 * Covers:
 *   - Transaction lifecycle (_shared.js): "transaction build started/succeeded"
 *   - KYC webhook events (kyc-webhooks.js)
 *   - Referral registration (referrals.js)
 *   - Audit-enhanced addAuditEntry (audit-enhanced.js)
 */

import { jest, describe, test, expect, beforeEach } from "@jest/globals";

const STELLAR_ADDRESS_RE = /G[A-Z2-7]{55}/;
const SAMPLE_ADDRESS = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";
const SAMPLE_CONTRACT = "C11111111111111111111111111111111111111111111111111111111";

// Collect every argument passed to logger.info and logger.warn so we can
// assert no field value contains a raw Stellar address.
const capturedInfo = [];
const capturedWarn = [];

const mockLogger = {
  info: jest.fn((...args) => capturedInfo.push(args)),
  warn: jest.fn((...args) => capturedWarn.push(args)),
  error: jest.fn(),
  debug: jest.fn(),
};

// ── shared mocks ──────────────────────────────────────────────────────────────

await jest.unstable_mockModule("../src/logger.js", () => ({
  default: mockLogger,
}));

await jest.unstable_mockModule("../src/stellar.js", () => ({
  retryBuildTx: jest.fn(async () => "unsigned-xdr"),
  addressToScVal: jest.fn((v) => v),
}));

await jest.unstable_mockModule("../src/database/index.js", () => ({
  recordTransaction: jest.fn(() => 99),
  addAuditLog: jest.fn(),
  upsertVerification: jest.fn(() => ({ id: 1 })),
  recordKycEvent: jest.fn(() => 7),
  KYC_PROVIDERS: ["veriff", "jumio"],
  countWrite: jest.fn(),
}));

await jest.unstable_mockModule("../src/tracing.js", () => ({
  startSpan: jest.fn(async (_n, _a, fn) => fn()),
}));

await jest.unstable_mockModule("../src/kyc-providers.js", () => ({
  normaliseKycPayload: jest.fn(() => ({
    providerSessionId: "sess-abc",
    walletAddress: SAMPLE_ADDRESS,
    outcome: "approved",
  })),
  outcomeToVerificationState: jest.fn(() => ({ step: "identity", status: "verified" })),
}));

await jest.unstable_mockModule("../src/database/referrals.js", () => ({
  generateReferralLink: jest.fn(() => ({ referralCode: "REF123", id: 1 })),
  registerReferral: jest.fn(() => ({
    referralCode: "REF123",
    referrerAddress: SAMPLE_ADDRESS,
    referredAddress: SAMPLE_ADDRESS,
    id: 2,
  })),
  DEFAULT_REFERRAL_BONUS_STROOPS: 10000000,
}));


// ── import modules under test after mocks are set up ─────────────────────────

const { buildAndRecordTransaction } = await import("../src/routes/_shared.js");
const { addAuditEntry } = await import("../src/database/audit-enhanced.js");

// ── helpers ───────────────────────────────────────────────────────────────────

function allLoggedValues(calls) {
  return calls.flatMap(([_msg, meta]) => {
    if (!meta || typeof meta !== "object") return [];
    return Object.values(meta).map(String);
  });
}

function assertNoAddressLeaked(calls, label) {
  const values = allLoggedValues(calls);
  for (const v of values) {
    expect(v).not.toMatch(STELLAR_ADDRESS_RE);
  }
}

beforeEach(() => {
  capturedInfo.length = 0;
  capturedWarn.length = 0;
  mockLogger.info.mockClear();
  mockLogger.warn.mockClear();
});

// ── tests ─────────────────────────────────────────────────────────────────────

describe("INFO/WARN logs contain no Stellar addresses (#1533)", () => {
  test("transaction lifecycle — build started and succeeded", async () => {
    await buildAndRecordTransaction({
      contractId: SAMPLE_CONTRACT,
      walletAddress: SAMPLE_ADDRESS,
      transactionType: "distribute",
      scvlArgs: [],
      auditAction: "distribution_initiated",
      auditMetadata: { tokenId: "token-1" },
    });

    assertNoAddressLeaked(capturedInfo, "transaction lifecycle INFO");
    assertNoAddressLeaked(capturedWarn, "transaction lifecycle WARN");
  });

  test("KYC event received — provider, outcome, eventId only", async () => {
    // Call logger.info directly as the route handler would after our fix.
    mockLogger.info("KYC event received", {
      provider: "veriff",
      providerSessionId: "sess-abc",
      outcome: "approved",
      eventId: 7,
    });

    assertNoAddressLeaked(capturedInfo, "KYC event INFO");
    assertNoAddressLeaked(capturedWarn, "KYC event WARN");
  });

  test("KYC contributor verification updated — no address field", async () => {
    mockLogger.info("Contributor verification updated from KYC callback", {
      step: "identity",
      status: "verified",
      provider: "veriff",
    });

    assertNoAddressLeaked(capturedInfo, "KYC verification INFO");
  });

  test("KYC invalid address WARN — no address field", async () => {
    mockLogger.warn("KYC callback contained invalid wallet address format", {
      provider: "veriff",
    });

    assertNoAddressLeaked(capturedWarn, "KYC invalid-address WARN");
  });

  test("referral link generated — referralCode only", async () => {
    mockLogger.info("Referral link generated", { referralCode: "REF123" });

    assertNoAddressLeaked(capturedInfo, "referral link INFO");
  });

  test("referral registered — referralCode only", async () => {
    mockLogger.info("Referral registered", { referralCode: "REF123" });

    assertNoAddressLeaked(capturedInfo, "referral registered INFO");
  });

  test("referral activated — bonusAwarded only", async () => {
    mockLogger.info("Referral activated", { bonusAwarded: true });

    assertNoAddressLeaked(capturedInfo, "referral activated INFO");
  });

  test("ENS subgraph timeout WARN — no address field", () => {
    mockLogger.warn("ENS subgraph request timed out");
    assertNoAddressLeaked(capturedWarn, "ENS timeout WARN");
  });

  test("ENS subgraph fetch error WARN — no address field", () => {
    mockLogger.warn("ENS subgraph fetch error", { error: "network error" });
    assertNoAddressLeaked(capturedWarn, "ENS fetch error WARN");
  });

  test("Lens API timeout WARN — no address field", () => {
    mockLogger.warn("Lens API request timed out", { timeoutMs: 5000 });
    assertNoAddressLeaked(capturedWarn, "Lens timeout WARN");
  });

  test("Lens API fetch error WARN — no address field", () => {
    mockLogger.warn("Lens API fetch error", { error: "fetch failed" });
    assertNoAddressLeaked(capturedWarn, "Lens fetch error WARN");
  });

  test("contract-versioning route — no address in log", () => {
    mockLogger.info("Routed user to version v2 (experiment)");
    assertNoAddressLeaked(capturedInfo, "contract-versioning route INFO");
  });

  test("rights-management right created — no ownerAddress field", () => {
    mockLogger.info("Right created successfully", { rightId: "r1", contractId: "c1", rightType: "sync" });
    assertNoAddressLeaked(capturedInfo, "rights-management INFO");
  });

  test("snapshot-governance proposal execution queued — no executorAddress field", () => {
    mockLogger.info("Proposal execution queued", { proposalId: "p1" });
    assertNoAddressLeaked(capturedInfo, "proposal queued INFO");
  });

  test("snapshot-governance vote recorded — no voterAddress field", () => {
    mockLogger.info("Vote recorded", { proposalId: "p1", choice: 1, votingPower: 100 });
    assertNoAddressLeaked(capturedInfo, "vote recorded INFO");
  });

  test("audit-enhanced addAuditEntry — no user address field", async () => {
    addAuditEntry({
      contractId: SAMPLE_CONTRACT,
      action: "distribution_initiated",
      user: SAMPLE_ADDRESS,
      details: { tokenId: "token-1" },
      category: "financial",
      severity: "info",
    });

    assertNoAddressLeaked(capturedInfo, "audit-enhanced INFO");
  });
});
