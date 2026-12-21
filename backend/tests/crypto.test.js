/**
 * Tests for the shared Stellar key format validator (#1583).
 */
import { describe, test, expect } from "@jest/globals";
import { validateKey, assertValidKey, KEY_TYPES } from "../src/crypto/key-validation.js";

const VALID_SECRET = "SD7FUKRJXGLCAECTHM2LOY4WNKDCAFYCZ34RSGCXEQ2FAYFE7GSY4LPT";
const VALID_PUBLIC = "GASHEEKOERGPW3Q5LRTVVJ7GQC2KLK2QORT3ZXMNPW5TU4HPGXUW6RFL";

describe("validateKey (#1583)", () => {
  describe("secret keys", () => {
    test("accepts a well-formed secret key", () => {
      expect(validateKey(VALID_SECRET, KEY_TYPES.SECRET)).toEqual({ valid: true });
    });

    test("rejects a key with the wrong prefix", () => {
      const result = validateKey("G" + VALID_SECRET.slice(1), KEY_TYPES.SECRET);
      expect(result.valid).toBe(false);
      expect(result.reason).toMatch(/Stellar secret key/);
    });

    test("rejects a key that is too short", () => {
      const result = validateKey("SAAAA", KEY_TYPES.SECRET);
      expect(result.valid).toBe(false);
    });

    test("rejects a key that is too long", () => {
      const result = validateKey(VALID_SECRET + "A", KEY_TYPES.SECRET);
      expect(result.valid).toBe(false);
    });

    test("rejects a key with invalid base32 characters", () => {
      const result = validateKey("S" + "0".repeat(55), KEY_TYPES.SECRET);
      expect(result.valid).toBe(false);
    });

    test("rejects a correctly-shaped key with a bad checksum", () => {
      // Right prefix and length, but not a real checksummed StrKey.
      const result = validateKey("S" + "A".repeat(55), KEY_TYPES.SECRET);
      expect(result.valid).toBe(false);
    });

    test("rejects non-string input", () => {
      expect(validateKey(null, KEY_TYPES.SECRET).valid).toBe(false);
      expect(validateKey(undefined, KEY_TYPES.SECRET).valid).toBe(false);
      expect(validateKey(12345, KEY_TYPES.SECRET).valid).toBe(false);
      expect(validateKey({}, KEY_TYPES.SECRET).valid).toBe(false);
    });

    test("rejects an empty or whitespace-only string", () => {
      expect(validateKey("", KEY_TYPES.SECRET).valid).toBe(false);
      expect(validateKey("   ", KEY_TYPES.SECRET).valid).toBe(false);
    });
  });

  describe("public keys", () => {
    test("accepts a well-formed public key", () => {
      expect(validateKey(VALID_PUBLIC, KEY_TYPES.PUBLIC)).toEqual({ valid: true });
    });

    test("rejects a secret key presented as a public key", () => {
      expect(validateKey(VALID_SECRET, KEY_TYPES.PUBLIC).valid).toBe(false);
    });

    test("rejects a key that is too short", () => {
      expect(validateKey("GAAAA", KEY_TYPES.PUBLIC).valid).toBe(false);
    });

    test("rejects a key with invalid base32 characters", () => {
      expect(validateKey("G" + "0".repeat(55), KEY_TYPES.PUBLIC).valid).toBe(false);
    });

    test("rejects non-string input", () => {
      expect(validateKey(null, KEY_TYPES.PUBLIC).valid).toBe(false);
    });
  });

  test("rejects an unknown key type", () => {
    expect(validateKey(VALID_PUBLIC, "something_else").valid).toBe(false);
  });

  describe("assertValidKey", () => {
    test("does not throw for a valid key", () => {
      expect(() => assertValidKey(VALID_SECRET, KEY_TYPES.SECRET)).not.toThrow();
    });

    test("throws with the validation reason for an invalid key", () => {
      expect(() => assertValidKey("not-a-key", KEY_TYPES.SECRET)).toThrow(
        /Invalid signing key format/,
      );
    });
  });
});
