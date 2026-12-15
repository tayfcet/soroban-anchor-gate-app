import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import {
  assertContractId,
  assertPositiveStroops,
  assertPublicKey,
  assertStellarAddress,
  isContractId,
  isPublicKey,
  isStellarAddress,
} from "./validation";
import * as sdk from "./index";

const validKeypair = Keypair.random();
const validPublicKey = validKeypair.publicKey();
const validSecret = validKeypair.secret();
const validContractId = StrKey.encodeContract(Buffer.alloc(32, 0x2a));

const nonStrings: readonly unknown[] = [
  undefined,
  null,
  0,
  42,
  1n,
  true,
  {},
  [],
  Symbol("addr"),
];

describe("validation guards", () => {
  test("entry point re-exports all validation helpers", () => {
    assert.strictEqual(sdk.isPublicKey, isPublicKey);
    assert.strictEqual(sdk.isContractId, isContractId);
    assert.strictEqual(sdk.isStellarAddress, isStellarAddress);
    assert.strictEqual(sdk.assertPublicKey, assertPublicKey);
    assert.strictEqual(sdk.assertContractId, assertContractId);
    assert.strictEqual(sdk.assertStellarAddress, assertStellarAddress);
    assert.strictEqual(sdk.assertPositiveStroops, assertPositiveStroops);
  });

  test("isPublicKey accepts canonical G... StrKeys and rejects all invalid variants", () => {
    assert.equal(isPublicKey(validPublicKey), true);
    assert.equal(isPublicKey(validContractId), false);
    assert.equal(isPublicKey(validSecret), false);

    for (const bad of [
      "",
      " ",
      ` ${validPublicKey}`,
      `${validPublicKey} `,
      `\n${validPublicKey}`,
      `${validPublicKey}\t`,
      validPublicKey.toLowerCase(),
      validPublicKey.slice(0, -1),
      `${validPublicKey}A`,
      "G".repeat(56),
      ...nonStrings,
    ]) {
      assert.equal(
        isPublicKey(bad),
        false,
        `expected isPublicKey(${JSON.stringify(String(bad))}) to be false`
      );
    }
  });

  test("isContractId accepts canonical C... StrKeys and rejects all invalid variants", () => {
    assert.equal(isContractId(validContractId), true);
    assert.equal(isContractId(validPublicKey), false);
    assert.equal(isContractId(validSecret), false);

    for (const bad of [
      "",
      " ",
      ` ${validContractId}`,
      `${validContractId} `,
      `${validContractId}\n`,
      `\t${validContractId}`,
      validContractId.toLowerCase(),
      validContractId.slice(0, -1),
      `${validContractId}A`,
      "C".repeat(56),
      ...nonStrings,
    ]) {
      assert.equal(
        isContractId(bad),
        false,
        `expected isContractId(${JSON.stringify(String(bad))}) to be false`
      );
    }
  });

  test("isStellarAddress accepts G... and C... and rejects whitespace, secrets, and non-strings", () => {
    assert.equal(isStellarAddress(validPublicKey), true);
    assert.equal(isStellarAddress(validContractId), true);
    assert.equal(isStellarAddress(validSecret), false);

    for (const bad of [
      "",
      "   ",
      ` ${validPublicKey}`,
      `${validPublicKey} `,
      ` ${validContractId}`,
      `${validContractId} `,
      `${validContractId}\r\n`,
      "INVALID",
      ...nonStrings,
    ]) {
      assert.equal(isStellarAddress(bad), false);
    }
  });

  test("assertPublicKey narrows valid keys and distinguishes TypeError vs Error", () => {
    const candidate: unknown = validPublicKey;
    assert.doesNotThrow(() => assertPublicKey(candidate, "payer"));
    const narrowed: string = candidate as string;
    assert.equal(narrowed, validPublicKey);

    for (const nonStr of nonStrings) {
      assert.throws(() => assertPublicKey(nonStr, "payer"), (err: unknown) => {
        return err instanceof TypeError && /payer/.test(err.message);
      });
    }

    for (const invalidStr of [
      "",
      ` ${validPublicKey}`,
      `${validPublicKey} `,
      validContractId,
      validSecret,
      "BAD",
    ]) {
      assert.throws(
        () => assertPublicKey(invalidStr, "payer"),
        (err: unknown) => {
          return (
            err instanceof Error &&
            !(err instanceof TypeError) &&
            /payer/.test(err.message)
          );
        }
      );
    }
  });

  test("assertContractId narrows valid IDs and distinguishes TypeError vs Error", () => {
    const candidate: unknown = validContractId;
    assert.doesNotThrow(() => assertContractId(candidate, "token"));

    for (const nonStr of nonStrings) {
      assert.throws(() => assertContractId(nonStr, "token"), (err: unknown) => {
        return err instanceof TypeError && /token/.test(err.message);
      });
    }

    for (const invalidStr of [
      "",
      ` ${validContractId}`,
      `${validContractId} `,
      validPublicKey,
      validSecret,
      "BAD",
    ]) {
      assert.throws(
        () => assertContractId(invalidStr, "token"),
        (err: unknown) => {
          return (
            err instanceof Error &&
            !(err instanceof TypeError) &&
            /token/.test(err.message)
          );
        }
      );
    }
  });

  test("assertStellarAddress accepts G... and C... and preserves formatted address message", () => {
    assert.doesNotThrow(() => assertStellarAddress(validPublicKey, "beneficiary"));
    assert.doesNotThrow(() => assertStellarAddress(validContractId, "token"));

    for (const nonStr of nonStrings) {
      assert.throws(
        () => assertStellarAddress(nonStr, "treasury"),
        (err: unknown) =>
          err instanceof TypeError &&
          /treasury must be a formatted Stellar address/.test(err.message)
      );
    }

    for (const invalidStr of [
      "",
      ` ${validPublicKey}`,
      `${validContractId} `,
      validSecret,
      "INVALID",
    ]) {
      assert.throws(
        () => assertStellarAddress(invalidStr, "treasury"),
        (err: unknown) =>
          err instanceof Error &&
          !(err instanceof TypeError) &&
          /treasury must be a formatted Stellar address/.test(err.message)
      );
    }
  });

  test("assertPositiveStroops requires strictly positive bigints", () => {
    assert.doesNotThrow(() => assertPositiveStroops(1n, "Amount"));
    assert.doesNotThrow(() => assertPositiveStroops(10_000_000n));
    assert.doesNotThrow(() => assertPositiveStroops((1n << 127n) - 1n));

    for (const nonBigint of [0, 1, 100.5, "100", null, undefined, {}, []]) {
      assert.throws(
        () => assertPositiveStroops(nonBigint, "Amount"),
        (err: unknown) =>
          err instanceof TypeError && /Amount must be a bigint/.test(err.message)
      );
    }

    for (const nonPositive of [0n, -1n, -10_000_000n]) {
      assert.throws(
        () => assertPositiveStroops(nonPositive, "Amount"),
        (err: unknown) =>
          err instanceof RangeError &&
          /Amount must be greater than zero/.test(err.message)
      );
    }
  });

  test("config and client validators preserve TypeError vs Error and reject whitespace", () => {
    assert.throws(
      () => sdk.createNetworkConfig("testnet", { contractId: ` ${validContractId}` }),
      TypeError
    );
    assert.throws(
      () =>
        sdk.validateNetworkConfig({
          ...sdk.TESTNET,
          contractId: `${validContractId} `,
        }),
      TypeError
    );
    assert.throws(
      () => sdk.createClientConfig(sdk.TESTNET, ` ${validContractId}`),
      (err: unknown) => err instanceof Error && !(err instanceof TypeError)
    );
    assert.equal(sdk.isValidAddress(` ${validPublicKey}`), false);
    assert.equal(sdk.isValidAddress(`${validContractId} `), false);

    const client = new sdk.EscrowGateClient(sdk.createClientConfig(sdk.TESTNET));
    assert.throws(
      () =>
        client.buildCreateEscrowTx({
          payer: validPublicKey,
          beneficiary: validPublicKey,
          token: validContractId,
          amount: 0n,
          profileHashHex: "ab".repeat(32),
          lockDurationSeconds: 60n,
        }),
      RangeError
    );
    assert.throws(
      () =>
        client.buildCreateEscrowTx({
          payer: validPublicKey,
          beneficiary: validPublicKey,
          token: validContractId,
          amount: 100 as unknown as bigint,
          profileHashHex: "ab".repeat(32),
          lockDurationSeconds: 60n,
        }),
      TypeError
    );
  });
});
