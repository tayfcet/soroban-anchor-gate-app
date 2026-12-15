/**
 * KYC oracle attestation signing.
 *
 * Verified financial oracles attest to a user's KYC profile by signing the
 * pair `(user_address, profile_hash)` together with the time of attestation.
 * The signed payload is domain-separated and binary-encoded so the same bytes
 * can be passed to Soroban's `env.crypto().ed25519_verify(public_key,
 * signature, message)` without any re-interpretation on-chain.
 *
 * @packageDocumentation
 */

import {
  Address,
  Keypair,
  StrKey,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";

/**
 * Domain separator prepended to every KYC attestation payload.
 *
 * It prevents a signature over a KYC commitment from being replayed as a
 * signature for any other message signed by the same oracle key.
 */
const KYC_DOMAIN = Buffer.from("SOROBAN_ANCHOR_GATE_KYC_V1\0", "utf8");

/** Maximum value representable by a Soroban `u64` timestamp. */
const U64_MAX = (1n << 64n) - 1n;

/**
 * Signed attestation returned by {@link signKycCommitment}.
 *
 * Every field is already in the exact form consumed by an on-chain
 * `ed25519_verify` call: 32-byte public key, 64-byte signature, and the
 * `Bytes` message that was signed.
 */
export interface KycAttestation {
  /** User account the attestation applies to, as a `G...` StrKey. */
  userAddress: string;
  /** 64-character lowercase hex SHA-256 profile commitment. */
  profileHashHex: string;
  /** Unix timestamp, in seconds, at which the profile was attested. */
  timestamp: bigint;
  /** Oracle public key as a `G...` account address. */
  publicKey: string;
  /** Oracle public key as 32-byte hex, for `BytesN<32>` contract arguments. */
  publicKeyHex: string;
  /** Canonical payload that was signed, as hex, for `Bytes` contract arguments. */
  messageHex: string;
  /** Ed25519 signature as 128-character lowercase hex, for `BytesN<64>`. */
  signatureHex: string;
}

/**
 * Builds the canonical byte payload an oracle signs for a KYC commitment.
 *
 * The encoding is frozen: the domain separator, the raw user address bytes, a
 * single `0x00` separator, the 32-byte profile hash, and the timestamp as an
 * 8-byte big-endian unsigned integer.
 *
 * @param userAddress - User account the attestation applies to.
 * @param profileHashHex - 64-character hex profile commitment.
 * @param timestamp - Unix timestamp in seconds, as a non-negative integer.
 * @returns The payload bytes, suitable for `ed25519_verify`.
 * @throws {Error} If the address, hash, or timestamp is malformed.
 */
export function buildKycCommitmentPayload(
  userAddress: string,
  profileHashHex: string,
  timestamp: bigint
): Uint8Array {
  if (!StrKey.isValidEd25519PublicKey(userAddress)) {
    throw new Error(`Invalid user address: ${userAddress}`);
  }
  if (!/^[0-9a-fA-F]{64}$/.test(profileHashHex)) {
    throw new Error("profileHash must be exactly 32 bytes (64 hex characters)");
  }
  if (typeof timestamp !== "bigint") {
    throw new Error("timestamp must be a bigint");
  }
  if (timestamp < 0n || timestamp > U64_MAX) {
    throw new Error("timestamp must be a non-negative u64");
  }

  const timestampBytes = Buffer.alloc(8);
  timestampBytes.writeBigUInt64BE(timestamp);

  return new Uint8Array(
    Buffer.concat([
      KYC_DOMAIN,
      Buffer.from(userAddress, "utf8"),
      Buffer.from([0x00]),
      Buffer.from(profileHashHex, "hex"),
      timestampBytes,
    ])
  );
}

/**
 * Signs a user's KYC commitment with an oracle's Ed25519 key.
 *
 * The private key never leaves the caller's process. The returned signature
 * and payload can be submitted verbatim to the escrow contract, whose
 * `env.crypto().ed25519_verify` implementation accepts the same Ed25519
 * scheme.
 *
 * @param privateKey - Oracle secret key as a `S...` StrKey, or a 32-byte hex seed.
 * @param userAddress - User account the attestation applies to.
 * @param profileHash - 64-character hex SHA-256 commitment to the user's profile.
 * @param timestamp - Unix timestamp in seconds, as a non-negative integer.
 * @returns The signed attestation, including the public key and payload.
 * @throws {Error} If the secret key, address, hash, or timestamp is invalid.
 *
 * @example
 * ```ts
 * const attestation = signKycCommitment(
 *   oracleSecret,
 *   "G...",
 *   profileHashHex,
 *   1_700_000_000n
 * );
 * // attestation.signatureHex is 128 hex characters
 * ```
 */
export function signKycCommitment(
  privateKey: string,
  userAddress: string,
  profileHash: string,
  timestamp: bigint
): KycAttestation {
  const payload = buildKycCommitmentPayload(userAddress, profileHash, timestamp);

  let keypair: Keypair;
  try {
    keypair = Keypair.fromSecret(privateKey);
  } catch {
    throw new Error("Invalid KYC oracle private key");
  }

  const signature = keypair.sign(Buffer.from(payload));

  return {
    userAddress,
    profileHashHex: profileHash.toLowerCase(),
    timestamp,
    publicKey: keypair.publicKey(),
    publicKeyHex: Buffer.from(keypair.rawPublicKey()).toString("hex"),
    messageHex: Buffer.from(payload).toString("hex"),
    signatureHex: Buffer.from(signature).toString("hex"),
  };
}

/** Hexadecimal pattern for 32-byte values (`BytesN<32>`). */
const HEX_32_PATTERN = /^[0-9a-fA-F]{64}$/;

/** Hexadecimal pattern for 64-byte values (`BytesN<64>`). */
const HEX_64_PATTERN = /^[0-9a-fA-F]{128}$/;

/**
 * Decoded on-chain KYC attestation record returned by `get_kyc_attestation`.
 *
 * Mirrors the contract's `KycAttestation` struct (`profile_hash`,
 * `oracle_pubkey`, `attested_at`).
 */
export interface OnChainKycAttestation {
  /** 64-character lowercase hex SHA-256 profile commitment (`BytesN<32>`). */
  profileHashHex: string;
  /** 64-character lowercase hex Ed25519 oracle public key (`BytesN<32>`). */
  oraclePubkeyHex: string;
  /** Unix timestamp, in seconds, when the attestation was signed (`u64`). */
  attestedAt: bigint;
}

/**
 * Signed payload and metadata produced by {@link signOnChainKycAttestation}.
 */
export interface SignedOnChainKycAttestation {
  /** 64-character lowercase hex SHA-256 profile commitment (`BytesN<32>`). */
  profileHashHex: string;
  /** Unix timestamp, in seconds, when the attestation was signed (`u64`). */
  attestedAt: bigint;
  /** Oracle Ed25519 public key as a `G...` Stellar account StrKey. */
  oraclePublicKey: string;
  /** 64-character lowercase hex Ed25519 oracle public key (`BytesN<32>`). */
  oraclePubkeyHex: string;
  /** Canonical 40-byte message (`profile_hash (32B) || attested_at LE (8B)`). */
  payload: Uint8Array;
  /** 80-character lowercase hex representation of {@link payload}. */
  payloadHex: string;
  /** Raw 64-byte Ed25519 signature (`BytesN<64>`). */
  signature: Uint8Array;
  /** 128-character lowercase hex Ed25519 signature (`BytesN<64>`). */
  signatureHex: string;
}

/**
 * Arguments for registering or revoking a trusted KYC oracle via `register_kyc_oracle`.
 */
export interface RegisterKycOracleParams {
  /** Admin Stellar address (`G...` or `C...`) authorizing the update. */
  caller: string;
  /** 32-byte Ed25519 oracle public key as 64-hex text or a 32-byte `Uint8Array`. */
  oraclePubkey: string | Uint8Array;
  /** Whether the oracle should be trusted (`true`) or revoked (`false`). */
  trusted: boolean;
}

/**
 * Arguments for submitting an on-chain KYC attestation via `verify_kyc_attestation`.
 */
export interface VerifyKycAttestationParams {
  /** User Stellar address (`G...` or `C...`) receiving the attestation. */
  user: string;
  /** 32-byte profile commitment as 64-hex text or a 32-byte `Uint8Array`. */
  profileHash: string | Uint8Array;
  /** Unix timestamp, in seconds, at which the attestation was signed (`u64`). */
  attestedAt: bigint;
  /** 64-byte Ed25519 signature as 128-hex text or a 64-byte `Uint8Array`. */
  signature: string | Uint8Array;
  /** 32-byte Ed25519 oracle public key as 64-hex text or a 32-byte `Uint8Array`. */
  oraclePubkey: string | Uint8Array;
}

/**
 * Options for reading a user's on-chain KYC attestation via `get_kyc_attestation`.
 */
export interface GetKycAttestationOptions {
  /** Injectable Soroban RPC server, primarily for tests or custom transports. */
  server?: Pick<rpc.Server, "simulateTransaction">;
  /** Optional `G...` source account used when building the read-only simulation transaction. */
  sourceAccount?: string;
}

/**
 * Validates that a value is a canonical `G...` or `C...` Stellar StrKey.
 *
 * @param address - Candidate address string.
 * @param field - Field name for error messages.
 * @returns The validated address string.
 * @throws {Error} If the address is invalid or contains surrounding whitespace.
 */
function requireStellarAddress(address: unknown, field: string): string {
  if (
    typeof address !== "string" ||
    address.trim() !== address ||
    address === "" ||
    (!StrKey.isValidEd25519PublicKey(address) &&
      !StrKey.isValidContract(address))
  ) {
    throw new Error(`Invalid ${field} address: ${String(address)}`);
  }
  return address;
}

/**
 * Validates and parses a fixed-length byte value from hex or `Uint8Array`.
 *
 * @param value - Fixed-width hex string (`2 * expectedLength` chars) or `Uint8Array`.
 * @param expectedLength - Required byte length (`32` or `64`).
 * @param field - Field name for error messages.
 * @returns A fresh `Uint8Array` of length `expectedLength`.
 * @throws {Error} If the input type, hex format, or byte length is invalid.
 */
function parseFixedBytes(
  value: unknown,
  expectedLength: 32 | 64,
  field: string
): Uint8Array {
  if (value instanceof Uint8Array) {
    if (value.length !== expectedLength) {
      throw new Error(
        `${field} must be exactly ${expectedLength} bytes (got ${value.length})`
      );
    }
    return new Uint8Array(value);
  }
  if (typeof value === "string") {
    const pattern = expectedLength === 32 ? HEX_32_PATTERN : HEX_64_PATTERN;
    if (!pattern.test(value)) {
      throw new Error(
        `${field} must be exactly ${expectedLength} bytes (${expectedLength * 2} hex characters)`
      );
    }
    return new Uint8Array(Buffer.from(value, "hex"));
  }
  throw new Error(
    `${field} must be a ${expectedLength}-byte Uint8Array or ${expectedLength * 2}-character hex string`
  );
}

/**
 * Validates a `u64` timestamp value represented as a JavaScript `bigint`.
 *
 * @param value - Candidate timestamp.
 * @param field - Field name for error messages.
 * @throws {Error} If `value` is not a `bigint` in `0..=2^64-1`.
 */
function assertU64Timestamp(value: unknown, field: string): asserts value is bigint {
  if (typeof value !== "bigint") {
    throw new Error(`${field} must be a bigint`);
  }
  if (value < 0n || value > U64_MAX) {
    throw new Error(`${field} must be a non-negative u64`);
  }
}

/**
 * Builds the 40-byte message verified on-chain by `verify_kyc_attestation`.
 *
 * Matches `contracts/src/lib.rs`: `profile_hash (32 bytes) || attested_at.to_le_bytes() (8 bytes)`.
 *
 * @param profileHash - 32-byte profile hash as 64-hex text or a 32-byte `Uint8Array`.
 * @param attestedAt - Unix timestamp in seconds (`u64` non-negative `bigint`).
 * @returns The 40-byte payload suitable for Ed25519 signing/verification.
 * @throws {Error} If `profileHash` is not 32 bytes or `attestedAt` is not a `u64` bigint.
 */
export function buildOnChainKycPayload(
  profileHash: string | Uint8Array,
  attestedAt: bigint
): Uint8Array {
  const hashBytes = parseFixedBytes(profileHash, 32, "profileHash");
  assertU64Timestamp(attestedAt, "attestedAt");

  const tsBytes = Buffer.alloc(8);
  tsBytes.writeBigUInt64LE(attestedAt);

  return new Uint8Array(Buffer.concat([Buffer.from(hashBytes), tsBytes]));
}

/**
 * Signs an on-chain KYC attestation payload with an oracle's Ed25519 private key.
 *
 * Signs the exact 40-byte little-endian payload checked by the contract's
 * `verify_kyc_attestation` method (`profile_hash || attested_at.to_le_bytes()`).
 *
 * @param privateKey - Oracle secret key as an `S...` StrKey or 64-hex seed.
 * @param profileHash - 32-byte profile hash as 64-hex text or a 32-byte `Uint8Array`.
 * @param attestedAt - Unix timestamp in seconds (`u64` non-negative `bigint`).
 * @returns Signed attestation fields ready for {@link buildVerifyKycAttestationArgs}.
 * @throws {Error} If the private key, profile hash, or timestamp is invalid.
 */
export function signOnChainKycAttestation(
  privateKey: string,
  profileHash: string | Uint8Array,
  attestedAt: bigint
): SignedOnChainKycAttestation {
  const payload = buildOnChainKycPayload(profileHash, attestedAt);
  const hashBytes = payload.subarray(0, 32);

  let keypair: Keypair;
  try {
    if (typeof privateKey === "string" && HEX_32_PATTERN.test(privateKey)) {
      keypair = Keypair.fromRawEd25519Seed(Buffer.from(privateKey, "hex"));
    } else {
      keypair = Keypair.fromSecret(privateKey);
    }
  } catch {
    throw new Error("Invalid KYC oracle private key");
  }

  const signature = new Uint8Array(keypair.sign(Buffer.from(payload)));
  const oraclePubkeyBytes = keypair.rawPublicKey();

  return {
    profileHashHex: Buffer.from(hashBytes).toString("hex"),
    attestedAt,
    oraclePublicKey: keypair.publicKey(),
    oraclePubkeyHex: Buffer.from(oraclePubkeyBytes).toString("hex"),
    payload,
    payloadHex: Buffer.from(payload).toString("hex"),
    signature,
    signatureHex: Buffer.from(signature).toString("hex"),
  };
}

/**
 * Builds ScVal arguments for the contract's `register_kyc_oracle` method.
 *
 * @param params - Caller address, 32-byte oracle public key, and trust flag.
 * @returns ScVal arguments in contract call order (`caller`, `oracle_pubkey`, `trusted`).
 * @throws {Error} If `params` is malformed or any argument fails validation.
 */
export function buildRegisterKycOracleArgs(
  params: RegisterKycOracleParams
): xdr.ScVal[] {
  if (params === null || typeof params !== "object" || Array.isArray(params)) {
    throw new Error("RegisterKycOracleParams must be an object");
  }
  const caller = requireStellarAddress(params.caller, "caller");
  const oraclePubkey = parseFixedBytes(params.oraclePubkey, 32, "oraclePubkey");
  if (typeof params.trusted !== "boolean") {
    throw new Error("trusted must be a boolean");
  }

  return [
    new Address(caller).toScVal(),
    xdr.ScVal.scvBytes(Buffer.from(oraclePubkey)),
    xdr.ScVal.scvBool(params.trusted),
  ];
}

/**
 * Builds ScVal arguments for the contract's `verify_kyc_attestation` method.
 *
 * @param params - User address, 32-byte profile hash, attestation timestamp,
 *   64-byte Ed25519 signature, and 32-byte oracle public key.
 * @returns ScVal arguments in contract call order (`user`, `profile_hash`,
 *   `attested_at`, `signature`, `oracle_pubkey`).
 * @throws {Error} If any address, byte width, or `u64` timestamp is invalid.
 */
export function buildVerifyKycAttestationArgs(
  params: VerifyKycAttestationParams
): xdr.ScVal[] {
  if (params === null || typeof params !== "object" || Array.isArray(params)) {
    throw new Error("VerifyKycAttestationParams must be an object");
  }
  const user = requireStellarAddress(params.user, "user");
  const profileHash = parseFixedBytes(params.profileHash, 32, "profileHash");
  assertU64Timestamp(params.attestedAt, "attestedAt");
  const signature = parseFixedBytes(params.signature, 64, "signature");
  const oraclePubkey = parseFixedBytes(params.oraclePubkey, 32, "oraclePubkey");

  return [
    new Address(user).toScVal(),
    xdr.ScVal.scvBytes(Buffer.from(profileHash)),
    nativeToScVal(params.attestedAt, { type: "u64" }),
    xdr.ScVal.scvBytes(Buffer.from(signature)),
    xdr.ScVal.scvBytes(Buffer.from(oraclePubkey)),
  ];
}

/**
 * Builds ScVal arguments for the contract's `get_kyc_attestation` query.
 *
 * @param user - Stellar address (`G...` or `C...`) to look up.
 * @returns ScVal arguments containing `user`.
 * @throws {Error} If `user` is not a valid Stellar address.
 */
export function buildGetKycAttestationArgs(user: string): xdr.ScVal[] {
  const validatedUser = requireStellarAddress(user, "user");
  return [new Address(validatedUser).toScVal()];
}

/**
 * Decodes the contract's `KycAttestation` struct into an {@link OnChainKycAttestation}.
 *
 * @param scVal - Soroban `scvMap` struct returned by `get_kyc_attestation`.
 * @returns Decoded profile hash hex, oracle public key hex, and timestamp.
 * @throws {Error} If `scVal` is not a struct or any field is missing or malformed.
 */
export function scValToOnChainKycAttestation(
  scVal: xdr.ScVal
): OnChainKycAttestation {
  if (!(scVal instanceof xdr.ScVal) || scVal.type !== "scvMap" || !scVal.map) {
    throw new Error("KycAttestation must be a Soroban struct ScVal (scvMap)");
  }

  const fields = new Map<string, xdr.ScVal>();
  for (const entry of scVal.map) {
    const key = scValToNative(entry.key);
    if (typeof key !== "string") {
      throw new Error("KycAttestation contains a non-symbol field name");
    }
    fields.set(key, entry.val);
  }

  const profileHashVal = fields.get("profile_hash");
  if (!profileHashVal) {
    throw new Error('KycAttestation is missing required field "profile_hash"');
  }
  if (profileHashVal.type !== "scvBytes") {
    throw new Error("profile_hash must be a Soroban bytes ScVal");
  }
  if (profileHashVal.bytes.value.length !== 32) {
    throw new Error(
      `profile_hash must be exactly 32 bytes (got ${profileHashVal.bytes.value.length})`
    );
  }

  const oraclePubkeyVal = fields.get("oracle_pubkey");
  if (!oraclePubkeyVal) {
    throw new Error('KycAttestation is missing required field "oracle_pubkey"');
  }
  if (oraclePubkeyVal.type !== "scvBytes") {
    throw new Error("oracle_pubkey must be a Soroban bytes ScVal");
  }
  if (oraclePubkeyVal.bytes.value.length !== 32) {
    throw new Error(
      `oracle_pubkey must be exactly 32 bytes (got ${oraclePubkeyVal.bytes.value.length})`
    );
  }

  const attestedAtVal = fields.get("attested_at");
  if (!attestedAtVal) {
    throw new Error('KycAttestation is missing required field "attested_at"');
  }
  if (attestedAtVal.type !== "scvU64") {
    throw new Error("attested_at must be a Soroban scvU64 ScVal");
  }

  return {
    profileHashHex: Buffer.from(profileHashVal.bytes.value).toString("hex"),
    oraclePubkeyHex: Buffer.from(oraclePubkeyVal.bytes.value).toString("hex"),
    attestedAt: scValToNative(attestedAtVal) as bigint,
  };
}
