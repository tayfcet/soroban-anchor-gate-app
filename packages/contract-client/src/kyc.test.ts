import assert from "node:assert";
import { test, describe } from "node:test";
import {
  Keypair,
  SorobanDataBuilder,
  Transaction,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import {
  buildGetKycAttestationArgs,
  buildKycCommitmentPayload,
  buildOnChainKycPayload,
  buildRegisterKycOracleArgs,
  buildVerifyKycAttestationArgs,
  scValToOnChainKycAttestation,
  signKycCommitment,
  signOnChainKycAttestation,
} from "./kyc";
import { ContractError, EscrowGateClient } from "./index";

const oracle = Keypair.random();
const user = Keypair.random().publicKey();
const profileHash = "e0a9e37d5cb17ded767cf3b2c5a6b12b58403f1a92c909f8555f9c93e18d91e4";
const timestamp = 1_700_000_000n;

describe("signKycCommitment", () => {
  test("produces a verifiable Ed25519 attestation", () => {
    const attestation = signKycCommitment(
      oracle.secret(),
      user,
      profileHash,
      timestamp
    );

    assert.strictEqual(attestation.userAddress, user);
    assert.strictEqual(attestation.publicKey, oracle.publicKey());
    assert.strictEqual(
      attestation.publicKeyHex,
      Buffer.from(oracle.rawPublicKey()).toString("hex")
    );
    assert.strictEqual(attestation.signatureHex.length, 128);
    assert.strictEqual(attestation.messageHex.length > 0, true);

    const verified = Keypair.fromPublicKey(attestation.publicKey).verify(
      Buffer.from(attestation.messageHex, "hex"),
      Buffer.from(attestation.signatureHex, "hex")
    );
    assert.strictEqual(verified, true);
  });

  test("is deterministic for identical inputs", () => {
    const first = signKycCommitment(oracle.secret(), user, profileHash, timestamp);
    const second = signKycCommitment(oracle.secret(), user, profileHash, timestamp);
    assert.strictEqual(first.signatureHex, second.signatureHex);
    assert.strictEqual(first.messageHex, second.messageHex);
  });

  test("binds the signature to address, hash and timestamp", () => {
    const attestation = signKycCommitment(oracle.secret(), user, profileHash, timestamp);
    const signature = Buffer.from(attestation.signatureHex, "hex");
    const verifier = Keypair.fromPublicKey(oracle.publicKey());

    const tampered = buildKycCommitmentPayload(
      user,
      profileHash,
      timestamp + 1n
    );
    assert.strictEqual(verifier.verify(Buffer.from(tampered), signature), false);
  });

  test("normalizes uppercase profile hashes", () => {
    const attestation = signKycCommitment(
      oracle.secret(),
      user,
      profileHash.toUpperCase(),
      timestamp
    );
    assert.strictEqual(attestation.profileHashHex, profileHash);
  });

  test("rejects malformed inputs", () => {
    assert.throws(
      () => signKycCommitment("not-a-secret", user, profileHash, timestamp),
      /private key/
    );
    assert.throws(
      () => signKycCommitment(oracle.secret(), "GINVALID", profileHash, timestamp),
      /Invalid user address/
    );
    assert.throws(
      () => signKycCommitment(oracle.secret(), user, "abcd", timestamp),
      /64 hex characters/
    );
    assert.throws(
      () => signKycCommitment(oracle.secret(), user, profileHash, -1n),
      /non-negative u64/
    );
    assert.throws(
      () => buildKycCommitmentPayload(user, profileHash, 1n << 64n),
      /non-negative u64/
    );
  });
});

describe("on-chain KYC attestation submission and lookup helpers", () => {
  const contractId =
    "CBIHLECKLMXYK6FPHSGGVYF6AHNFRHR3T5EIFIS3PFQDFKDQWNR25PHT";
  const clientConfig = {
    contractId,
    rpcUrl: "https://soroban-testnet.stellar.org",
    networkPassphrase: "Test SDF Network ; September 2015",
  };
  const admin = Keypair.random().publicKey();
  const attestedAt = 1_700_000_123n;

  test("buildOnChainKycPayload builds 40-byte little-endian message matching contract", () => {
    const payload = buildOnChainKycPayload(profileHash, attestedAt);
    assert.strictEqual(payload.length, 40);

    const expectedTs = Buffer.alloc(8);
    expectedTs.writeBigUInt64LE(attestedAt);
    assert.deepStrictEqual(
      Buffer.from(payload.subarray(0, 32)),
      Buffer.from(profileHash, "hex")
    );
    assert.deepStrictEqual(Buffer.from(payload.subarray(32)), expectedTs);

    const fromBytes = buildOnChainKycPayload(
      new Uint8Array(Buffer.from(profileHash, "hex")),
      attestedAt
    );
    assert.deepStrictEqual(fromBytes, payload);
  });

  test("signOnChainKycAttestation signs with Ed25519 and verifies via Keypair", () => {
    const signingOracle = Keypair.random();
    const signed = signOnChainKycAttestation(
      signingOracle.secret(),
      profileHash.toUpperCase(),
      attestedAt
    );

    assert.strictEqual(signed.profileHashHex, profileHash);
    assert.strictEqual(signed.attestedAt, attestedAt);
    assert.strictEqual(signed.oraclePublicKey, signingOracle.publicKey());
    assert.strictEqual(
      signed.oraclePubkeyHex,
      Buffer.from(signingOracle.rawPublicKey()).toString("hex")
    );
    assert.strictEqual(signed.payload.length, 40);
    assert.strictEqual(signed.signature.length, 64);
    assert.strictEqual(signed.signatureHex.length, 128);

    const verified = Keypair.fromPublicKey(signingOracle.publicKey()).verify(
      Buffer.from(signed.payload),
      Buffer.from(signed.signature)
    );
    assert.strictEqual(verified, true);

    const rawSeedHex = Buffer.from(signingOracle.rawSecretKey()).toString("hex");
    const signedWithHexSeed = signOnChainKycAttestation(
      rawSeedHex,
      profileHash,
      attestedAt
    );
    assert.strictEqual(signedWithHexSeed.signatureHex, signed.signatureHex);
  });

  test("enforces strict 32-byte and 64-byte widths for hex and Uint8Array inputs", () => {
    const validPubkey = oracle.rawPublicKey();
    const validSig = new Uint8Array(64).fill(0xab);

    for (const bad32 of [
      "abcd",
      profileHash.slice(0, 62),
      `${profileHash}00`,
      `0x${profileHash}`,
      ` ${profileHash}`,
      profileHash.replace(/^e/, "z"),
      new Uint8Array(31),
      new Uint8Array(33),
    ]) {
      assert.throws(
        () =>
          buildRegisterKycOracleArgs({
            caller: admin,
            oraclePubkey: bad32,
            trusted: true,
          }),
        /oraclePubkey must be exactly 32 bytes/
      );
      assert.throws(
        () =>
          buildVerifyKycAttestationArgs({
            user,
            profileHash: bad32,
            attestedAt,
            signature: validSig,
            oraclePubkey: validPubkey,
          }),
        /profileHash must be exactly 32 bytes/
      );
    }

    const validSigHex = Buffer.from(validSig).toString("hex");
    for (const bad64 of [
      "ab".repeat(63),
      "ab".repeat(65),
      `0x${validSigHex}`,
      validSigHex.replace(/^a/, "z"),
      new Uint8Array(63),
      new Uint8Array(65),
    ]) {
      assert.throws(
        () =>
          buildVerifyKycAttestationArgs({
            user,
            profileHash,
            attestedAt,
            signature: bad64,
            oraclePubkey: validPubkey,
          }),
        /signature must be exactly 64 bytes/
      );
    }

    assert.throws(
      () =>
        buildVerifyKycAttestationArgs({
          user,
          profileHash,
          attestedAt: -1n,
          signature: validSig,
          oraclePubkey: validPubkey,
        }),
      /attestedAt must be a non-negative u64/
    );
    assert.throws(
      () =>
        buildVerifyKycAttestationArgs({
          user: "INVALID_USER",
          profileHash,
          attestedAt,
          signature: validSig,
          oraclePubkey: validPubkey,
        }),
      /Invalid user address/
    );
  });

  test("registerKycOracle and verifyKycAttestation build contract operations", () => {
    const client = new EscrowGateClient(clientConfig);
    const signingOracle = Keypair.random();
    const signed = signOnChainKycAttestation(
      signingOracle.secret(),
      profileHash,
      attestedAt
    );

    const regArgs = client.buildRegisterKycOracleTx({
      caller: admin,
      oraclePubkey: signed.oraclePubkeyHex,
      trusted: true,
    });
    assert.strictEqual(regArgs.length, 3);
    assert.strictEqual(scValToNative(regArgs[0]), admin);
    assert.strictEqual(
      Buffer.from(scValToNative(regArgs[1]) as Uint8Array).toString("hex"),
      signed.oraclePubkeyHex
    );
    assert.strictEqual(scValToNative(regArgs[2]), true);

    const regOp = client.registerKycOracle({
      caller: admin,
      oraclePubkey: signed.oraclePubkeyHex,
      trusted: false,
    });
    assert.strictEqual(regOp.body.type, "invokeHostFunction");

    const verifyArgs = client.buildVerifyKycAttestationTx({
      user,
      profileHash: signed.profileHashHex,
      attestedAt: signed.attestedAt,
      signature: signed.signature,
      oraclePubkey: signed.oraclePubkeyHex,
    });
    assert.strictEqual(verifyArgs.length, 5);
    assert.strictEqual(scValToNative(verifyArgs[0]), user);
    assert.strictEqual(
      Buffer.from(scValToNative(verifyArgs[1]) as Uint8Array).toString("hex"),
      signed.profileHashHex
    );
    assert.strictEqual(scValToNative(verifyArgs[2]), attestedAt);
    assert.strictEqual(
      Buffer.from(scValToNative(verifyArgs[3]) as Uint8Array).toString("hex"),
      signed.signatureHex
    );
    assert.strictEqual(
      Buffer.from(scValToNative(verifyArgs[4]) as Uint8Array).toString("hex"),
      signed.oraclePubkeyHex
    );

    const verifyOp = client.verifyKycAttestation({
      user,
      profileHash: signed.profileHashHex,
      attestedAt: signed.attestedAt,
      signature: signed.signatureHex,
      oraclePubkey: signed.oraclePubkeyHex,
    });
    assert.strictEqual(verifyOp.body.type, "invokeHostFunction");
    assert.strictEqual(
      verifyOp.toXDR("base64"),
      client.buildOperation("verify_kyc_attestation", verifyArgs).toXDR("base64")
    );
  });

  test("scValToOnChainKycAttestation decodes struct and rejects malformed values", () => {
    const oraclePubkeyHex = Buffer.from(oracle.rawPublicKey()).toString("hex");
    const scVal = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("attested_at"),
        val: nativeToScVal(attestedAt, { type: "u64" }),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("oracle_pubkey"),
        val: xdr.ScVal.scvBytes(Buffer.from(oraclePubkeyHex, "hex")),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("profile_hash"),
        val: xdr.ScVal.scvBytes(Buffer.from(profileHash, "hex")),
      }),
    ]);

    assert.deepStrictEqual(scValToOnChainKycAttestation(scVal), {
      profileHashHex: profileHash,
      oraclePubkeyHex,
      attestedAt,
    });

    assert.throws(
      () => scValToOnChainKycAttestation(nativeToScVal(123)),
      /must be a Soroban struct/
    );
    assert.throws(
      () =>
        scValToOnChainKycAttestation(
          xdr.ScVal.scvMap([
            new xdr.ScMapEntry({
              key: xdr.ScVal.scvSymbol("profile_hash"),
              val: xdr.ScVal.scvBytes(Buffer.alloc(31)),
            }),
          ])
        ),
      /profile_hash must be exactly 32 bytes/
    );
  });

  test("getKycAttestation queries mock RPC and maps contract errors", async () => {
    const client = new EscrowGateClient(clientConfig);
    const oraclePubkeyHex = Buffer.from(oracle.rawPublicKey()).toString("hex");
    const retval = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("attested_at"),
        val: nativeToScVal(attestedAt, { type: "u64" }),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("oracle_pubkey"),
        val: xdr.ScVal.scvBytes(Buffer.from(oraclePubkeyHex, "hex")),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("profile_hash"),
        val: xdr.ScVal.scvBytes(Buffer.from(profileHash, "hex")),
      }),
    ]);

    const getArgs = buildGetKycAttestationArgs(user);
    assert.strictEqual(getArgs.length, 1);
    assert.strictEqual(scValToNative(getArgs[0]), user);
    assert.strictEqual(
      client.buildGetKycAttestationTx(user)[0].toXDR("base64"),
      getArgs[0].toXDR("base64")
    );

    let capturedTx: Transaction | undefined;
    const okServer: Pick<rpc.Server, "simulateTransaction"> = {
      simulateTransaction: async (tx: Transaction) => {
        capturedTx = tx;
        return {
          id: "sim-kyc-ok",
          latestLedger: 120,
          events: [],
          _parsed: true,
          minResourceFee: "100",
          transactionData: new SorobanDataBuilder(),
          result: { auth: [], retval },
        } as unknown as rpc.Api.SimulateTransactionResponse;
      },
    };

    const attestation = await client.getKycAttestation(user, {
      server: okServer,
      sourceAccount: admin,
    });
    assert.deepStrictEqual(attestation, {
      profileHashHex: profileHash,
      oraclePubkeyHex,
      attestedAt,
    });
    assert.ok(capturedTx);
    assert.strictEqual(capturedTx.source, admin);

    const errServer: Pick<rpc.Server, "simulateTransaction"> = {
      simulateTransaction: async () =>
        ({
          id: "sim-kyc-err",
          latestLedger: 120,
          events: [],
          _parsed: true,
          error: "HostError: Error(Contract, #33)",
        }) as unknown as rpc.Api.SimulateTransactionResponse,
    };

    await assert.rejects(
      client.getKycAttestation(user, { server: errServer }),
      (caught: unknown) => {
        assert.ok(caught instanceof ContractError);
        assert.strictEqual(caught.code, 33);
        assert.strictEqual(caught.contractId, contractId);
        return true;
      }
    );

    await assert.rejects(
      client.getKycAttestation("INVALID", { server: okServer }),
      /Invalid user address/
    );
    await assert.rejects(
      client.getKycAttestation(user, { server: okServer, sourceAccount: "BAD" }),
      /Invalid sourceAccount address/
    );
  });
});
