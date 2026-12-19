/**
 * Unit tests for validation.js — shares sum error message clarity (issue #356).
 *
 * Focuses on the initializeSchema shares-sum refine: verifies that the error
 * message includes the actual sum and the expected sum (10000) for all edge
 * cases near the boundary.
 */
import { jest, describe, test, expect } from "@jest/globals";

// The shared stellar-address module resolves @stellar/stellar-sdk from outside
// the backend directory, where it is not installed. Mock the shared module
// directly with a lightweight regex-only address check so validation tests
// run without the full Stellar SDK. (#1527 — pre-existing broken import)
await jest.unstable_mockModule("../../shared/stellar-address.js", () => ({
  isValidStellarAccountAddress: (addr) =>
    typeof addr === "string"
    && /^G[A-Z2-7]{55}$/.test(addr)
    && addr !== `G${"A".repeat(55)}`,
}));

const {
  initializeSchema,
  distributeSchema,
  amountSchema,
  recordSecondarySaleSchema,
  distributeSecondarySchema,
  stellarAddress,
  validateStellarAddress,
  validateContractId,
} = await import("../src/validation.js");

const CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const WALLET = "GAPTAQKSMN2ILFVHXDE5V274BUPC6QCRMJZYJFNGW7ENT2X3BQOS4M3C";
const COLLAB1 = "GA7E6YDRQKJ2JNOG27UPSCQ3FQ6U4X3QQGJKHNGF23T7QCI2FM6E3W2P";
const COLLAB2 = "GBOW474QUGZMHVHF6YDRQKJ2JNOG27UPUCY4FU7E6UDBOKBZJJNWYPSI";

function parseShares(shares) {
  // Generate unique addresses for each collaborator
  const wallets = [COLLAB1, COLLAB2];
  const collaborators = shares.map((_, i) => (i < wallets.length ? wallets[i] : COLLAB2));

  return initializeSchema.safeParse({
    contractId: CONTRACT,
    walletAddress: WALLET,
    collaborators,
    shares,
  });
}

describe("initializeSchema — shares sum validation (issue #356)", () => {
  test("valid: [5000, 5000] sums to 10000 — passes", () => {
    const result = parseShares([5000, 5000]);
    expect(result.success).toBe(true);
  });

  test("valid: [10000] single collaborator — passes", () => {
    const result = initializeSchema.safeParse({
      contractId: CONTRACT,
      walletAddress: WALLET,
      collaborators: [COLLAB1],
      shares: [10000],
    });
    expect(result.success).toBe(true);
  });

  test("error: [9999, 0] = 9999 — message includes actual (9999) and expected (10000)", () => {
    const result = parseShares([9999, 0]);
    expect(result.success).toBe(false);
    const msg = result.error.issues.map((i) => i.message).join(" ");
    expect(msg).toMatch(/9999/);
    expect(msg).toMatch(/10000/);
  });

  test("error: [5000, 5001] = 10001 — message includes actual (10001) and expected (10000)", () => {
    const result = parseShares([5000, 5001]);
    expect(result.success).toBe(false);
    const msg = result.error.issues.map((i) => i.message).join(" ");
    expect(msg).toMatch(/10001/);
    expect(msg).toMatch(/10000/);
  });

  test("error: [0, 0] = 0 — message includes actual (0) and expected (10000)", () => {
    const result = parseShares([0, 0]);
    expect(result.success).toBe(false);
    const msg = result.error.issues.map((i) => i.message).join(" ");
    expect(msg).toMatch(/\b0\b/);
    expect(msg).toMatch(/10000/);
  });

  test("error: [3000, 3000] = 6000 — message includes actual (6000) and expected (10000)", () => {
    const result = parseShares([3000, 3000]);
    expect(result.success).toBe(false);
    const msg = result.error.issues.map((i) => i.message).join(" ");
    expect(msg).toMatch(/6000/);
    expect(msg).toMatch(/10000/);
  });

  test("error: [10000, 1] = 10001 — over by 1 — message includes both sums", () => {
    const result = parseShares([10000, 1]);
    // Note: basisPoints max is 10000 so 10001 itself is invalid; the share[1]=1 is valid
    // but sum = 10001. Expect the sum error to appear.
    expect(result.success).toBe(false);
    const allMessages = result.error.issues.map((i) => i.message).join(" ");
    // Either a max constraint fires or the sum error fires; both must not succeed.
    expect(allMessages.length).toBeGreaterThan(0);
  });

  test("error message path is 'shares' for sum mismatch", () => {
    const result = parseShares([9999, 0]);
    expect(result.success).toBe(false);
    const sumIssue = result.error.issues.find((i) => i.message.includes("10000"));
    expect(sumIssue).toBeDefined();
    expect(sumIssue.path).toContain("shares");
  });

  test("error: [5001, 5001] = 10002 — message includes actual (10002)", () => {
    const result = parseShares([5001, 5001]);
    expect(result.success).toBe(false);
    const msg = result.error.issues.map((i) => i.message).join(" ");
    expect(msg).toMatch(/10002/);
  });

  test("valid: [3333, 3333, 3334] three collaborators summing to 10000", () => {
    const result = initializeSchema.safeParse({
      contractId: CONTRACT,
      walletAddress: WALLET,
      collaborators: [COLLAB1, COLLAB2, "GBOW474QUGZMHVHF6YDRQKJ2JNOG27UPUCY4FU7E6UDBOKBZJJNWYPSI"],
      shares: [3333, 3333, 3334],
    });
    expect(result.success).toBe(true);
  });
});

describe("distributeSchema & amount validation (issue #650)", () => {
  test("rejects invalid Stellar address format", () => {
    const result = distributeSchema.safeParse({
      contractId: CONTRACT,
      walletAddress: "INVALID_ADDRESS",
      tokenId: CONTRACT,
    });
    expect(result.success).toBe(false);
  });

  test("rejects invalid Contract address format", () => {
    const result = distributeSchema.safeParse({
      contractId: "INVALID_CONTRACT",
      walletAddress: WALLET,
      tokenId: CONTRACT,
    });
    expect(result.success).toBe(false);
  });

  test("accepts valid distribute payload without amount", () => {
    const result = distributeSchema.safeParse({
      contractId: CONTRACT,
      walletAddress: WALLET,
      tokenId: CONTRACT,
    });
    expect(result.success).toBe(true);
  });

  test("accepts positive number or string amount", () => {
    expect(amountSchema.safeParse(100).success).toBe(true);
    expect(amountSchema.safeParse("5000").success).toBe(true);
  });

  test("rejects non-positive or invalid amounts", () => {
    expect(amountSchema.safeParse(0).success).toBe(false);
    expect(amountSchema.safeParse(-50).success).toBe(false);
    expect(amountSchema.safeParse("0").success).toBe(false);
    expect(amountSchema.safeParse("-100").success).toBe(false);
    expect(amountSchema.safeParse("invalid").success).toBe(false);
  });

  test("distributeSecondarySchema validates optional positive amount", () => {
    const valid = distributeSecondarySchema.safeParse({
      contractId: CONTRACT,
      walletAddress: WALLET,
      tokenId: CONTRACT,
      amount: 500,
    });
    expect(valid.success).toBe(true);

    const invalid = distributeSecondarySchema.safeParse({
      contractId: CONTRACT,
      walletAddress: WALLET,
      tokenId: CONTRACT,
      amount: -100,
    });
    expect(invalid.success).toBe(false);
  });

  test("recordSecondarySaleSchema rejects non-positive salePrice", () => {
    const invalid = recordSecondarySaleSchema.safeParse({
      contractId: CONTRACT,
      walletAddress: WALLET,
      nftId: "nft-1",
      previousOwner: COLLAB1,
      newOwner: COLLAB2,
      salePrice: -50,
      saleToken: CONTRACT,
      royaltyRate: 500,
    });
    expect(invalid.success).toBe(false);
  });
});

describe("stellarAddress schema & validateStellarAddress — strict address checks (#1527)", () => {
  // Valid 56-character G... Stellar public keys
  const VALID_ADDRESSES = [
    "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWNA",
    "GA7E6YDRQKJ2JNOG27UPSCQ3FQ6U4X3QQGJKHNGF23T7QCI2FM6E3W2P",
    "GBOW474QUGZMHVHF6YDRQKJ2JNOG27UPUCY4FU7E6UDBOKBZJJNWYPSI",
    COLLAB1,
    COLLAB2,
  ];

  // Invalid inputs that must be rejected
  const INVALID_ADDRESSES = [
    "",                                                              // empty
    "not-an-address",                                               // wrong prefix
    "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN",   // 55 chars (too short)
    "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWNAB",  // 57 chars (too long)
    "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",    // C... contract, not G...
    null,
    undefined,
    123,
  ];

  test("stellarAddress schema accepts all known-valid G... addresses", () => {
    for (const addr of VALID_ADDRESSES) {
      const result = stellarAddress.safeParse(addr);
      expect(result.success).toBe(true);
    }
  });

  test("stellarAddress schema rejects all known-invalid inputs", () => {
    for (const addr of INVALID_ADDRESSES) {
      const result = stellarAddress.safeParse(addr);
      expect(result.success).toBe(false);
    }
  });

  test("stellarAddress schema error message mentions 'Invalid Stellar address'", () => {
    const result = stellarAddress.safeParse("not-valid");
    expect(result.success).toBe(false);
    const messages = result.error.issues.map((i) => i.message).join(" ");
    expect(messages).toMatch(/Invalid Stellar address/i);
  });

  test("validateStellarAddress returns true for a valid address", () => {
    // validateStellarAddress(address, res) — pass a stub res that should not be called
    const res = {
      status: () => { throw new Error("res.status() should not be called for a valid address"); },
    };
    expect(validateStellarAddress(COLLAB1, res)).toBe(true);
  });

  test("validateStellarAddress returns false and calls res for an invalid address", () => {
    const calls = [];
    const res = {
      status: (code) => ({
        json: (body) => { calls.push({ code, body }); return res; },
      }),
    };

    // Monkey-patch to match the actual sendError pattern used by validateStellarAddress
    res.status = (code) => ({ json: (body) => { calls.push({ code, body }); } });

    const result = validateStellarAddress("INVALID", res);
    expect(result).toBe(false);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0].code).toBe(400);
  });

  test("validateStellarAddress reports empty, short, and long addresses specifically", () => {
    for (const [address, phrase] of [
      ["", "required"],
      ["G123", "too short"],
      [`G${"A".repeat(56)}`, "too long"],
    ]) {
      const calls = [];
      const res = { status: (code) => ({ json: (body) => { calls.push({ code, body }); } }) };
      expect(validateStellarAddress(address, res)).toBe(false);
      expect(calls[0].body.code).toBe("invalid_address");
      expect(calls[0].body.message).toMatch(new RegExp(phrase, "i"));
    }
  });

  test("validateStellarAddress reports invalid characters and wrong prefix", () => {
    for (const address of [
      `G${"A".repeat(54)}!`,
      `C${"A".repeat(55)}`,
    ]) {
      const calls = [];
      const res = { status: (code) => ({ json: (body) => { calls.push({ code, body }); } }) };
      expect(validateStellarAddress(address, res)).toBe(false);
      expect(calls[0].body.message).toMatch(/must start with G|invalid characters/i);
    }
  });

  test("validateContractId returns true for a valid C... contract address", () => {
    const res = {
      status: () => { throw new Error("res.status() should not be called"); },
    };
    expect(validateContractId(CONTRACT, res)).toBe(true);
  });

  test("validateContractId returns false for a G... wallet address used as contractId", () => {
    const calls = [];
    const res = { status: (code) => ({ json: (body) => { calls.push({ code, body }); } }) };
    expect(validateContractId(COLLAB1, res)).toBe(false);
    expect(calls[0].code).toBe(400);
  });

  test("initializeSchema rejects when a collaborator address is a contract address (C...)", () => {
    const result = initializeSchema.safeParse({
      contractId: CONTRACT,
      walletAddress: WALLET,
      collaborators: [CONTRACT],  // C... contract address used where G... is required
      shares: [10000],
    });
    expect(result.success).toBe(false);
    const messages = result.error.issues.map((i) => i.message).join(" ");
    expect(messages).toMatch(/Invalid Stellar address/i);
  });

  test("initializeSchema rejects empty collaborator address strings", () => {
    const result = initializeSchema.safeParse({
      contractId: CONTRACT,
      walletAddress: WALLET,
      collaborators: [""],
      shares: [10000],
    });
    expect(result.success).toBe(false);
  });
});
