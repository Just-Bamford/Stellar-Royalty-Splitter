import { StrKey } from "@stellar/stellar-sdk";

export const STELLAR_ACCOUNT_ADDRESS_REGEX = /^G[A-Z2-7]{55}$/;
export const STELLAR_ACCOUNT_ADDRESS_LENGTH = 56;
export const INVALID_STELLAR_ACCOUNT_ADDRESS_MESSAGE =
  "Must be a valid Stellar account address (G..., 56 chars)";

export function normalizeStellarAccountAddress(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function isValidStellarAccountAddress(value) {
  if (typeof value !== "string") return false;
  const address = value;
  if (!STELLAR_ACCOUNT_ADDRESS_REGEX.test(address)) return false;
  return StrKey.isValidEd25519PublicKey(address);
}

export function getStellarAccountAddressError(value) {
  if (typeof value === "string" && value.trim().length === 0) return null;
  if (value === null || value === undefined) return "Stellar address is required";
  if (typeof value !== "string") return "Stellar address must be a string";
  if (value.length === 0) return "Stellar address is required";
  if (value.length < STELLAR_ACCOUNT_ADDRESS_LENGTH) {
    return `Stellar address is too short (got ${value.length}, expected ${STELLAR_ACCOUNT_ADDRESS_LENGTH})`;
  }
  if (value.length > STELLAR_ACCOUNT_ADDRESS_LENGTH) {
    return `Stellar address is too long (got ${value.length}, expected ${STELLAR_ACCOUNT_ADDRESS_LENGTH})`;
  }
  if (!value.startsWith("G")) return "Stellar address must start with G";
  if (!/^G[A-Z2-7]{55}$/.test(value)) {
    return "Stellar address contains invalid characters (only A-Z and digits 2-7 are allowed)";
  }
  if (!StrKey.isValidEd25519PublicKey(value)) {
    return "Stellar address has an invalid checksum";
  }
  return null;
}
