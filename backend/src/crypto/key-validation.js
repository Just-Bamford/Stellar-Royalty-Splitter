/**
 * Shared Stellar key format validation (#1583).
 *
 * Every cryptographic operation in this codebase that takes a Stellar
 * secret or public key already ends up catching whatever the SDK throws on
 * a malformed key — but each call site did so with its own ad hoc check
 * (a bare "starts with 'S'" prefix check in signing-key.js, a hand-rolled
 * regex in verify-signature.js, and no check at all before
 * `Keypair.fromSecret` in rpcSigning.js's `getKeypair()`, which could throw
 * uncaught the first time it's exercised with a misconfigured key). This
 * centralizes the check into one real StrKey-checksum-verified validator so
 * every caller validates the same way, before any expensive crypto
 * operation runs, and can produce a clean 400 instead of an uncaught throw.
 */

import StellarSdk from "@stellar/stellar-sdk";

const { StrKey } = StellarSdk;

export const KEY_TYPES = Object.freeze({
  SECRET: "secret",
  PUBLIC: "public",
});

/**
 * Validate a Stellar key's format (and checksum) before it is used in any
 * cryptographic operation.
 *
 * @param {unknown} key
 * @param {"secret"|"public"} type
 * @returns {{ valid: true } | { valid: false, reason: string }}
 */
export function validateKey(key, type) {
  if (typeof key !== "string" || key.trim().length === 0) {
    return { valid: false, reason: `${type} key must be a non-empty string` };
  }

  const trimmed = key.trim();

  if (type === KEY_TYPES.SECRET) {
    return StrKey.isValidEd25519SecretSeed(trimmed)
      ? { valid: true }
      : {
          valid: false,
          reason:
            "Invalid signing key format: expected a 56-character Stellar secret key starting with 'S'",
        };
  }

  if (type === KEY_TYPES.PUBLIC) {
    return StrKey.isValidEd25519PublicKey(trimmed)
      ? { valid: true }
      : {
          valid: false,
          reason:
            "Invalid key format: expected a 56-character Stellar public key starting with 'G'",
        };
  }

  return { valid: false, reason: `Unknown key type "${type}"` };
}

/**
 * Same check as `validateKey`, but throws on an invalid key so it can be
 * used as an early guard at the top of a function, before any crypto
 * operation runs.
 *
 * @param {unknown} key
 * @param {"secret"|"public"} type
 * @throws {Error} when the key is malformed
 */
export function assertValidKey(key, type) {
  const result = validateKey(key, type);
  if (!result.valid) {
    throw new Error(result.reason);
  }
}
