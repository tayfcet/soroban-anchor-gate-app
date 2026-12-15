/**
 * Shared StrKey address and positive-stroop validation guards.
 *
 * Every address predicate rejects non-strings, empty strings, surrounding
 * whitespace, and malformed Stellar StrKeys so callers fail fast with
 * consistent semantics across configuration, encoding, and client builders.
 *
 * @packageDocumentation
 */

import { StrKey } from "@stellar/stellar-sdk";

function isTrimmedNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "" && value.trim() === value;
}

/**
 * Checks whether a value is a canonical Stellar `G...` Ed25519 public key
 * with no surrounding whitespace.
 *
 * @param value - Candidate value to check.
 * @returns `true` when `value` is a formatted Ed25519 StrKey public key.
 */
export function isPublicKey(value: unknown): value is string {
  return (
    isTrimmedNonEmptyString(value) && StrKey.isValidEd25519PublicKey(value)
  );
}

/**
 * Checks whether a value is a canonical Soroban `C...` contract ID with no
 * surrounding whitespace.
 *
 * @param value - Candidate value to check.
 * @returns `true` when `value` is a formatted Soroban contract StrKey.
 */
export function isContractId(value: unknown): value is string {
  return isTrimmedNonEmptyString(value) && StrKey.isValidContract(value);
}

/**
 * Checks whether a value is a canonical Stellar `G...` account public key or
 * `C...` Soroban contract ID with no surrounding whitespace.
 *
 * @param value - Candidate address to check.
 * @returns `true` when `value` is a formatted account or contract StrKey.
 */
export function isStellarAddress(value: unknown): value is string {
  return isPublicKey(value) || isContractId(value);
}

/**
 * Asserts that a value is a canonical Stellar `G...` Ed25519 public key.
 *
 * @param value - Candidate public key.
 * @param field - Field name included in error messages. Defaults to `"publicKey"`.
 * @throws {TypeError} If `value` is not a string.
 * @throws {Error} If `value` has surrounding whitespace or is not a valid Ed25519 StrKey.
 */
export function assertPublicKey(
  value: unknown,
  field: string = "publicKey"
): asserts value is string {
  if (typeof value !== "string") {
    throw new TypeError(`${field} must be a valid Stellar public key`);
  }
  if (!isPublicKey(value)) {
    throw new Error(`${field} must be a valid Stellar public key: ${value}`);
  }
}

/**
 * Asserts that a value is a canonical Soroban `C...` contract ID.
 *
 * @param value - Candidate contract ID.
 * @param field - Field name included in error messages. Defaults to `"contractId"`.
 * @throws {TypeError} If `value` is not a string.
 * @throws {Error} If `value` has surrounding whitespace or is not a valid contract StrKey.
 */
export function assertContractId(
  value: unknown,
  field: string = "contractId"
): asserts value is string {
  if (typeof value !== "string") {
    throw new TypeError(`${field} must be a valid Stellar contract ID`);
  }
  if (!isContractId(value)) {
    throw new Error(`${field} must be a valid Stellar contract ID: ${value}`);
  }
}

/**
 * Asserts that a value is a canonical Stellar `G...` account or `C...`
 * contract address without surrounding whitespace.
 *
 * @param value - Candidate address.
 * @param field - Field name included in error messages. Defaults to `"address"`.
 * @throws {TypeError} If `value` is not a string.
 * @throws {Error} If `value` has surrounding whitespace or is not a valid StrKey.
 */
export function assertStellarAddress(
  value: unknown,
  field: string = "address"
): asserts value is string {
  if (typeof value !== "string") {
    throw new TypeError(`${field} must be a formatted Stellar address`);
  }
  if (!isStellarAddress(value)) {
    throw new Error(`${field} must be a formatted Stellar address: ${value}`);
  }
}

/**
 * Asserts that a value is a strictly positive `bigint` stroop amount.
 *
 * @param value - Candidate stroop amount.
 * @param field - Field name included in error messages. Defaults to `"amount"`.
 * @throws {TypeError} If `value` is not a `bigint`.
 * @throws {RangeError} If `value` is zero or negative.
 */
export function assertPositiveStroops(
  value: unknown,
  field: string = "amount"
): asserts value is bigint {
  if (typeof value !== "bigint") {
    throw new TypeError(`${field} must be a bigint`);
  }
  if (value <= 0n) {
    throw new RangeError(`${field} must be greater than zero`);
  }
}
