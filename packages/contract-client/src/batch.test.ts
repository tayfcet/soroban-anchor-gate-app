import assert from "node:assert";
import { describe, test } from "node:test";
import {
  FeeBumpTransaction,
  Keypair,
  Networks,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
} from "@stellar/stellar-sdk";
import {
  DEFAULT_TRANSACTION_TIMEOUT_SECONDS,
  MAX_BATCH_SIZE,
  TransactionSubmissionError,
  buildUnsignedBatchXDR,
  buildUnsignedXDR,
  decodeTransactionXDR,
  submitSignedBatchXDR,
  submitSignedXDR,
} from "./batch";
import type {
  BatchSubmissionItem,
  BatchSubmissionSummary,
  ContractCall,
} from "./batch";
import { MockWalletAdapter } from "./wallets";

const contractId =
  "CBIHLECKLMXYK6FPHSGGVYF6AHNFRHR3T5EIFIS3PFQDFKDQWNR25PHT";
const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
const HASH = "ab".repeat(32);

function invocation(overrides: Partial<ContractCall> = {}): ContractCall {
  return {
    sourceAccount: Keypair.random().publicKey(),
    sequence: "4294967296",
    contractId,
    method: "get_escrow",
    args: [nativeToScVal(1n, { type: "u64" })],
    networkPassphrase: TESTNET_PASSPHRASE,
    ...overrides,
  };
}

async function signedEnvelope(): Promise<string> {
  const keypair = Keypair.random();
  const wallet = new MockWalletAdapter({ keypair });
  const { address } = await wallet.connect();
  const unsigned = buildUnsignedXDR(
    invocation({ sourceAccount: address, method: "refund", args: [nativeToScVal(7n, { type: "u64" })] })
  );
  return wallet.signTransaction(unsigned, {
    networkPassphrase: TESTNET_PASSPHRASE,
  });
}

type SubmissionServer = Pick<rpc.Server, "sendTransaction" | "getTransaction">;

function fakeServer(
  send: unknown,
  get: unknown
): SubmissionServer {
  return {
    sendTransaction: async () => send,
    getTransaction: async () => get,
  } as unknown as SubmissionServer;
}

describe("buildUnsignedXDR", () => {
  test("serializes a transaction that round-trips without loss", () => {
    const call = invocation();
    const unsigned = buildUnsignedXDR(call);
    assert.equal(typeof unsigned, "string");
    assert.ok(unsigned.length > 100);

    const decoded = decodeTransactionXDR(unsigned, TESTNET_PASSPHRASE);
    if (decoded instanceof FeeBumpTransaction) {
      throw new Error("expected a single transaction envelope");
    }
    assert.equal(decoded.source, call.sourceAccount);
    // The builder advances the supplied account sequence by one.
    assert.equal(decoded.sequence, String(BigInt(call.sequence) + 1n));
    assert.equal(decoded.operations.length, 1);
    assert.equal(decoded.operations[0].type, "invokeHostFunction");
    assert.equal(decoded.signatures.length, 0);
    assert.equal(decoded.toXDR(), unsigned);
  });

  test("applies fee, timeout, and memo defaults", () => {
    const decoded = decodeTransactionXDR(
      buildUnsignedXDR(invocation()),
      TESTNET_PASSPHRASE
    );
    if (decoded instanceof FeeBumpTransaction) throw new Error("unexpected");
    assert.equal(decoded.fee, "100");
    assert.equal(decoded.memo.type, "none");
    assert.ok(decoded.timeBounds);
    const now = Math.floor(Date.now() / 1000);
    const maxTime = Number(decoded.timeBounds?.maxTime ?? 0);
    assert.ok(
      maxTime >= now + DEFAULT_TRANSACTION_TIMEOUT_SECONDS - 5 &&
        maxTime <= now + DEFAULT_TRANSACTION_TIMEOUT_SECONDS + 5,
      `expected the default timeout to be about ${DEFAULT_TRANSACTION_TIMEOUT_SECONDS}s`
    );
  });

  test("honors explicit fee, timeout, memo, and empty args", () => {
    const decoded = decodeTransactionXDR(
      buildUnsignedXDR(
        invocation({
          method: "get_counter",
          args: [],
          fee: "250",
          timeoutSeconds: 120,
          memo: "batch-1",
        })
      ),
      TESTNET_PASSPHRASE
    );
    if (decoded instanceof FeeBumpTransaction) throw new Error("unexpected");
    assert.equal(decoded.fee, "250");
    assert.equal(decoded.memo.type, "text");
    const memoValue = decoded.memo.value;
    const memoText =
      typeof memoValue === "string"
        ? memoValue
        : new TextDecoder().decode(memoValue as unknown as Uint8Array);
    assert.equal(memoText, "batch-1");
    assert.equal(decoded.operations.length, 1);
  });

  test("produces distinct envelopes for distinct contract arguments", () => {
    const sourceAccount = Keypair.random().publicKey();
    const first = buildUnsignedXDR(
      invocation({
        sourceAccount,
        args: [nativeToScVal(1n, { type: "u64" })],
      })
    );
    const second = buildUnsignedXDR(
      invocation({
        sourceAccount,
        args: [nativeToScVal(2n, { type: "u64" })],
      })
    );
    assert.notEqual(first, second);
  });

  test("rejects malformed invocations before serializing", () => {
    assert.throws(() => buildUnsignedXDR(invocation({ sourceAccount: "" })), /Invalid source account/);
    assert.throws(
      () => buildUnsignedXDR(invocation({ sourceAccount: contractId })),
      /Invalid source account/
    );
    assert.throws(() => buildUnsignedXDR(invocation({ sequence: "12a" })), /sequence/);
    assert.throws(() => buildUnsignedXDR(invocation({ sequence: "" })), /sequence/);
    assert.throws(() => buildUnsignedXDR(invocation({ contractId: "nope" })), /Invalid contract ID/);
    assert.throws(() => buildUnsignedXDR(invocation({ method: "1bad" })), /Invalid contract method/);
    assert.throws(() => buildUnsignedXDR(invocation({ method: "" })), /Invalid contract method/);
    assert.throws(
      () => buildUnsignedXDR(invocation({ networkPassphrase: "  " })),
      /Network passphrase cannot be empty/
    );
    assert.throws(() => buildUnsignedXDR(invocation({ fee: "-1" })), /fee/);
    assert.throws(
      () => buildUnsignedXDR(invocation({ timeoutSeconds: 0 })),
      /timeoutSeconds/
    );
    assert.throws(
      () => buildUnsignedXDR(invocation({ memo: "x".repeat(29) })),
      /28 UTF-8 bytes/
    );
    assert.throws(
      () =>
        buildUnsignedXDR(
          invocation({ args: "not-an-array" as unknown as ContractCall["args"] })
        ),
      /args must be an array/
    );
  });

  test("counts memo length in UTF-8 bytes", () => {
    assert.throws(
      () => buildUnsignedXDR(invocation({ memo: "é".repeat(15) })),
      /28 UTF-8 bytes/
    );
  });
});

describe("decodeTransactionXDR", () => {
  test("rejects empty input and passphrases", () => {
    assert.throws(() => decodeTransactionXDR("", TESTNET_PASSPHRASE), /non-empty/);
    assert.throws(() => decodeTransactionXDR("   ", TESTNET_PASSPHRASE), /non-empty/);
    assert.throws(
      () => decodeTransactionXDR(buildUnsignedXDR(invocation()), ""),
      /Network passphrase/
    );
  });

  test("wraps malformed XDR in a descriptive error", () => {
    assert.throws(
      () => decodeTransactionXDR("AAAA", TESTNET_PASSPHRASE),
      /Invalid transaction XDR/
    );
  });
});

describe("submitSignedXDR", () => {
  test("submits a signed envelope and returns the settled receipt", async () => {
    const signed = await signedEnvelope();
    const receipt = await submitSignedXDR(signed, {
      networkPassphrase: TESTNET_PASSPHRASE,
      server: fakeServer(
        { status: "PENDING", hash: HASH },
        { status: "SUCCESS", ledger: 42, createdAt: 1_700_000_000 }
      ),
    });

    assert.equal(receipt.hash, HASH);
    assert.equal(receipt.status, "SUCCESS");
    assert.equal(receipt.ledger, 42);
    assert.ok(receipt.attempts >= 1);
  });

  test("refuses unsigned envelopes without contacting RPC", async () => {
    let sent = false;
    const server = {
      sendTransaction: async () => {
        sent = true;
        return { status: "PENDING", hash: HASH };
      },
      getTransaction: async () => ({ status: "SUCCESS" }),
    } as unknown as SubmissionServer;

    const error = await submitSignedXDR(buildUnsignedXDR(invocation()), {
      networkPassphrase: TESTNET_PASSPHRASE,
      server,
    }).catch((caught: unknown) => caught);

    assert.ok(error instanceof TransactionSubmissionError);
    assert.equal(error.kind, "rejected");
    assert.equal(sent, false);
  });

  test("requires an RPC server or client configuration", async () => {
    const signed = await signedEnvelope();
    await assert.rejects(
      () =>
        submitSignedXDR(signed, { networkPassphrase: TESTNET_PASSPHRASE }),
      /Either options.server or options.config/
    );
  });

  test("maps RPC rejection to a non-retryable error", async () => {
    const signed = await signedEnvelope();
    const error = await submitSignedXDR(signed, {
      networkPassphrase: TESTNET_PASSPHRASE,
      server: fakeServer(
        { status: "ERROR", hash: HASH },
        { status: "NOT_FOUND" }
      ),
    }).catch((caught: unknown) => caught);

    assert.ok(error instanceof TransactionSubmissionError);
    assert.equal(error.kind, "rejected");
    assert.equal(error.retryable, false);
    assert.equal(error.hash, HASH);
  });

  test("marks TRY_AGAIN_LATER responses as retryable", async () => {
    const signed = await signedEnvelope();
    const error = await submitSignedXDR(signed, {
      networkPassphrase: TESTNET_PASSPHRASE,
      server: fakeServer({ status: "TRY_AGAIN_LATER" }, { status: "NOT_FOUND" }),
    }).catch((caught: unknown) => caught);

    assert.ok(error instanceof TransactionSubmissionError);
    assert.equal(error.kind, "retryable");
    assert.equal(error.retryable, true);
  });

  test("rejects responses without a transaction hash", async () => {
    const signed = await signedEnvelope();
    const error = await submitSignedXDR(signed, {
      networkPassphrase: TESTNET_PASSPHRASE,
      server: fakeServer({ status: "PENDING" }, { status: "SUCCESS" }),
    }).catch((caught: unknown) => caught);

    assert.ok(error instanceof TransactionSubmissionError);
    assert.equal(error.kind, "failed");
    assert.match(error.message, /did not return a transaction hash/);
  });

  test("surfaces a failed ledger result", async () => {
    const signed = await signedEnvelope();
    const error = await submitSignedXDR(signed, {
      networkPassphrase: TESTNET_PASSPHRASE,
      server: fakeServer(
        { status: "PENDING", hash: HASH },
        { status: "FAILED", ledger: 7 }
      ),
    }).catch((caught: unknown) => caught);

    assert.ok(error instanceof TransactionSubmissionError);
    assert.equal(error.kind, "failed");
    assert.equal(error.hash, HASH);
    assert.match(error.message, /did not settle successfully/);
  });

  test("reports a polling timeout", async () => {
    const signed = await signedEnvelope();
    const error = await submitSignedXDR(signed, {
      networkPassphrase: TESTNET_PASSPHRASE,
      server: fakeServer(
        { status: "PENDING", hash: HASH },
        { status: "NOT_FOUND" }
      ),
      timeoutMs: 1,
      initialDelayMs: 1,
      maxDelayMs: 1,
    }).catch((caught: unknown) => caught);

    assert.ok(error instanceof TransactionSubmissionError);
    assert.equal(error.kind, "timeout");
    assert.match(error.message, /polling deadline/);
  });

  test("wraps transport failures as retryable", async () => {
    const signed = await signedEnvelope();
    const server = {
      sendTransaction: async () => {
        throw new Error("socket hang up");
      },
      getTransaction: async () => ({ status: "SUCCESS" }),
    } as unknown as SubmissionServer;

    const error = await submitSignedXDR(signed, {
      networkPassphrase: TESTNET_PASSPHRASE,
      server,
    }).catch((caught: unknown) => caught);

    assert.ok(error instanceof TransactionSubmissionError);
    assert.equal(error.kind, "retryable");
    assert.match(error.message, /socket hang up/);
  });

  test("verifies the signed envelope still parses as a transaction", async () => {
    const signed = await signedEnvelope();
    const parsed = TransactionBuilder.fromXDR(signed, TESTNET_PASSPHRASE);
    assert.equal(parsed.signatures.length, 1);
  });

  test("rejects signed fee-bump envelopes without contacting RPC", async () => {
    const innerKeypair = Keypair.random();
    const feeKeypair = Keypair.random();
    const innerUnsigned = buildUnsignedXDR(
      invocation({ sourceAccount: innerKeypair.publicKey() })
    );
    const innerTx = TransactionBuilder.fromXDR(
      innerUnsigned,
      TESTNET_PASSPHRASE
    ) as Transaction;
    innerTx.sign(innerKeypair);
    const feeBump = TransactionBuilder.buildFeeBumpTransaction(
      feeKeypair.publicKey(),
      "200",
      innerTx,
      TESTNET_PASSPHRASE
    );
    feeBump.sign(feeKeypair);

    let sent = false;
    const server = {
      sendTransaction: async () => {
        sent = true;
        return { status: "PENDING", hash: HASH };
      },
      getTransaction: async () => ({ status: "SUCCESS" }),
    } as unknown as SubmissionServer;

    const error = await submitSignedXDR(feeBump.toXDR(), {
      networkPassphrase: TESTNET_PASSPHRASE,
      server,
    }).catch((caught: unknown) => caught);

    assert.ok(error instanceof TransactionSubmissionError);
    assert.equal(error.kind, "rejected");
    assert.match(error.message, /Fee-bump envelopes are not supported/);
    assert.equal(sent, false);
  });
});

describe("buildUnsignedBatchXDR", () => {
  test("rejects empty, non-array, and invalid batch size inputs", () => {
    assert.throws(
      () => buildUnsignedBatchXDR("not-an-array" as unknown as ContractCall[]),
      TypeError
    );
    assert.throws(() => buildUnsignedBatchXDR([]), /Batch cannot be empty/);
    assert.throws(
      () => buildUnsignedBatchXDR([invocation()], { maxBatchSize: 0 }),
      RangeError
    );
    assert.throws(
      () => buildUnsignedBatchXDR([invocation()], { maxBatchSize: -1 }),
      RangeError
    );
    assert.throws(
      () => buildUnsignedBatchXDR([invocation()], { maxBatchSize: 1.5 }),
      RangeError
    );
    assert.throws(
      () => buildUnsignedBatchXDR([invocation()], null as unknown as { maxBatchSize?: number }),
      TypeError
    );
  });

  test("accepts MAX_BATCH_SIZE calls and rejects MAX_BATCH_SIZE + 1", () => {
    assert.equal(MAX_BATCH_SIZE, 20);
    const sourceAccount = Keypair.random().publicKey();
    const validCalls = Array.from({ length: MAX_BATCH_SIZE }, (_, i) =>
      invocation({
        sourceAccount,
        sequence: String(1000n + BigInt(i)),
        args: [nativeToScVal(BigInt(i + 1), { type: "u64" })],
      })
    );

    const xdrs = buildUnsignedBatchXDR(validCalls);
    assert.equal(xdrs.length, MAX_BATCH_SIZE);
    for (let i = 0; i < xdrs.length; i++) {
      const decoded = decodeTransactionXDR(xdrs[i], TESTNET_PASSPHRASE);
      if (decoded instanceof FeeBumpTransaction) throw new Error("unexpected");
      assert.equal(decoded.sequence, String(1001n + BigInt(i)));
    }

    const tooManyCalls = [
      ...validCalls,
      invocation({
        sourceAccount,
        sequence: String(1000n + BigInt(MAX_BATCH_SIZE)),
      }),
    ];
    assert.throws(
      () => buildUnsignedBatchXDR(tooManyCalls),
      (err: unknown) =>
        err instanceof RangeError &&
        new RegExp(`exceeds maximum allowed size of ${MAX_BATCH_SIZE}`).test(
          err.message
        )
    );

    // Custom maxBatchSize override
    assert.throws(
      () =>
        buildUnsignedBatchXDR(validCalls.slice(0, 3), { maxBatchSize: 2 }),
      RangeError
    );
  });

  test("enforces strict +1 sequence increments per account while keeping accounts independent", () => {
    const accountA = Keypair.random().publicKey();
    const accountB = Keypair.random().publicKey();

    const validInterleaved = buildUnsignedBatchXDR([
      invocation({ sourceAccount: accountA, sequence: "10" }),
      invocation({ sourceAccount: accountB, sequence: "500" }),
      invocation({ sourceAccount: accountA, sequence: "11" }),
      invocation({ sourceAccount: accountB, sequence: "501" }),
      invocation({ sourceAccount: accountA, sequence: "12" }),
    ]);
    assert.equal(validInterleaved.length, 5);
    const decodedSequences = validInterleaved.map((xdr) => {
      const tx = decodeTransactionXDR(xdr, TESTNET_PASSPHRASE);
      if (tx instanceof FeeBumpTransaction) throw new Error("unexpected");
      return [tx.source, tx.sequence];
    });
    assert.deepStrictEqual(decodedSequences, [
      [accountA, "11"],
      [accountB, "501"],
      [accountA, "12"],
      [accountB, "502"],
      [accountA, "13"],
    ]);

    // Duplicate sequence for same account fails
    assert.throws(
      () =>
        buildUnsignedBatchXDR([
          invocation({ sourceAccount: accountA, sequence: "10" }),
          invocation({ sourceAccount: accountA, sequence: "10" }),
        ]),
      /must increment sequence to 11 \(got 10\)/
    );

    // Skipped sequence for same account fails
    assert.throws(
      () =>
        buildUnsignedBatchXDR([
          invocation({ sourceAccount: accountA, sequence: "10" }),
          invocation({ sourceAccount: accountA, sequence: "12" }),
        ]),
      /must increment sequence to 11 \(got 12\)/
    );

    // Decreasing sequence across interleaved calls fails
    assert.throws(
      () =>
        buildUnsignedBatchXDR([
          invocation({ sourceAccount: accountA, sequence: "10" }),
          invocation({ sourceAccount: accountB, sequence: "500" }),
          invocation({ sourceAccount: accountA, sequence: "9" }),
        ]),
      /must increment sequence to 11 \(got 9\)/
    );
  });
});

describe("submitSignedBatchXDR", () => {
  test("rejects empty, non-array, or invalid options inputs", async () => {
    await assert.rejects(
      () =>
        submitSignedBatchXDR("not-array" as unknown as string[], {
          networkPassphrase: TESTNET_PASSPHRASE,
          server: fakeServer({}, {}),
        }),
      TypeError
    );
    await assert.rejects(
      () =>
        submitSignedBatchXDR([], {
          networkPassphrase: TESTNET_PASSPHRASE,
          server: fakeServer({}, {}),
        }),
      /Batch cannot be empty/
    );
    await assert.rejects(
      () =>
        submitSignedBatchXDR(["AAAA"], null as unknown as Parameters<typeof submitSignedBatchXDR>[1]),
      TypeError
    );
    await assert.rejects(
      () =>
        submitSignedBatchXDR(["AAAA"], {
          networkPassphrase: "   ",
          server: fakeServer({}, {}),
        }),
      /Network passphrase cannot be empty/
    );
    await assert.rejects(
      () =>
        submitSignedBatchXDR(["AAAA"], {
          networkPassphrase: TESTNET_PASSPHRASE,
        }),
      /Either options.server or options.config/
    );
  });

  test("submits sequentially and collects partial failure diagnostics without unhandled rejections", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      const keypair = Keypair.random();
      const unsignedBatch = buildUnsignedBatchXDR([
        invocation({ sourceAccount: keypair.publicKey(), sequence: "100" }),
        invocation({ sourceAccount: keypair.publicKey(), sequence: "101" }),
        invocation({ sourceAccount: keypair.publicKey(), sequence: "102" }),
        invocation({ sourceAccount: keypair.publicKey(), sequence: "103" }),
        invocation({ sourceAccount: keypair.publicKey(), sequence: "104" }),
      ]);
      const signedBatch = unsignedBatch.map((xdr) => {
        const tx = TransactionBuilder.fromXDR(
          xdr,
          TESTNET_PASSPHRASE
        ) as Transaction;
        tx.sign(keypair);
        return tx.toXDR();
      });

      // Also build an unsigned envelope, a corrupt envelope, a fee-bump envelope,
      // and a wrong-network (Mainnet-signed) envelope to verify batch item failures.
      const feeKeypair = Keypair.random();
      const innerTx = TransactionBuilder.fromXDR(
        unsignedBatch[0],
        TESTNET_PASSPHRASE
      ) as Transaction;
      innerTx.sign(keypair);
      const feeBump = TransactionBuilder.buildFeeBumpTransaction(
        feeKeypair.publicKey(),
        "200",
        innerTx,
        TESTNET_PASSPHRASE
      );
      feeBump.sign(feeKeypair);

      const mainnetUnsigned = buildUnsignedXDR(
        invocation({
          sourceAccount: keypair.publicKey(),
          sequence: "105",
          networkPassphrase: Networks.PUBLIC,
        })
      );
      const mainnetTx = TransactionBuilder.fromXDR(
        mainnetUnsigned,
        Networks.PUBLIC
      ) as Transaction;
      mainnetTx.sign(keypair);
      const wrongNetworkSigned = mainnetTx.toXDR();

      // Verify offline hash mismatch on wrong-network decoding
      const decodedWrongNetwork = decodeTransactionXDR(
        wrongNetworkSigned,
        TESTNET_PASSPHRASE
      ) as Transaction;
      assert.equal(
        keypair.verify(
          decodedWrongNetwork.hash(),
          decodedWrongNetwork.signatures[0].signature
        ),
        false
      );

      const allEnvelopes = [
        signedBatch[0], // 0: SUCCESS
        signedBatch[1], // 1: ERROR (rejected)
        signedBatch[2], // 2: TRY_AGAIN_LATER (retryable)
        signedBatch[3], // 3: FAILED (failed)
        signedBatch[4], // 4: timeout
        unsignedBatch[0], // 5: unsigned rejected pre-RPC
        feeBump.toXDR(), // 6: fee-bump rejected pre-RPC
        "CORRUPT_XDR", // 7: corrupt XDR decode failure
        wrongNetworkSigned, // 8: wrong-network rejected by Testnet RPC (tx_bad_auth)
      ];

      const hashes = [
        "11".repeat(32),
        "22".repeat(32),
        "33".repeat(32),
        "44".repeat(32),
        "55".repeat(32),
        "66".repeat(32),
      ];
      let rpcCallIndex = 0;
      const sendOrder: string[] = [];

      const server = {
        sendTransaction: async (tx: Transaction) => {
          sendOrder.push(tx.toXDR());
          const idx = rpcCallIndex++;
          if (idx === 0) return { status: "PENDING", hash: hashes[0] };
          if (idx === 1) return { status: "ERROR", hash: hashes[1] };
          if (idx === 2) return { status: "TRY_AGAIN_LATER" };
          if (idx === 3) return { status: "PENDING", hash: hashes[3] };
          if (idx === 4) return { status: "PENDING", hash: hashes[4] };
          return { status: "ERROR", hash: hashes[5] };
        },
        getTransaction: async (hash: string) => {
          if (hash === hashes[0]) return { status: "SUCCESS", ledger: 101 };
          if (hash === hashes[3]) return { status: "FAILED", ledger: 102 };
          return { status: "NOT_FOUND" };
        },
      } as unknown as SubmissionServer;

      const items: BatchSubmissionItem[] = await submitSignedBatchXDR(
        allEnvelopes,
        {
          networkPassphrase: TESTNET_PASSPHRASE,
          server,
          timeoutMs: 1,
          initialDelayMs: 1,
          maxDelayMs: 1,
        }
      );

      // Wait one macrotask tick to ensure no delayed unhandled rejections fire
      await new Promise((resolve) => setTimeout(resolve, 10));

      assert.equal(unhandled.length, 0);
      assert.equal(items.length, allEnvelopes.length);
      assert.equal(sendOrder.length, 6); // 5 signed + wrongNetworkSigned; 5,6,7 skipped RPC

      const summary: BatchSubmissionSummary = {
        total: items.length,
        succeeded: items.filter((item) => item.ok).length,
        failed: items.filter((item) => !item.ok).length,
        items,
      };
      assert.equal(summary.total, 9);
      assert.equal(summary.succeeded, 1);
      assert.equal(summary.failed, 8);

      // 0: SUCCESS
      assert.equal(items[0].index, 0);
      assert.equal(items[0].ok, true);
      if (items[0].ok) {
        assert.equal(items[0].submission.hash, hashes[0]);
        assert.equal(items[0].submission.ledger, 101);
      }

      // 1: ERROR -> TransactionSubmissionError("rejected")
      assert.equal(items[1].ok, false);
      if (!items[1].ok) {
        assert.ok(items[1].error instanceof TransactionSubmissionError);
        assert.equal(items[1].error.kind, "rejected");
        assert.equal(items[1].error.hash, hashes[1]);
      }

      // 2: TRY_AGAIN_LATER -> TransactionSubmissionError("retryable")
      assert.equal(items[2].ok, false);
      if (!items[2].ok) {
        assert.ok(items[2].error instanceof TransactionSubmissionError);
        assert.equal(items[2].error.kind, "retryable");
        assert.equal(items[2].error.retryable, true);
      }

      // 3: FAILED -> TransactionSubmissionError("failed")
      assert.equal(items[3].ok, false);
      if (!items[3].ok) {
        assert.ok(items[3].error instanceof TransactionSubmissionError);
        assert.equal(items[3].error.kind, "failed");
        assert.equal(items[3].error.hash, hashes[3]);
      }

      // 4: timeout -> TransactionSubmissionError("timeout")
      assert.equal(items[4].ok, false);
      if (!items[4].ok) {
        assert.ok(items[4].error instanceof TransactionSubmissionError);
        assert.equal(items[4].error.kind, "timeout");
        assert.equal(items[4].error.hash, hashes[4]);
      }

      // 5: unsigned -> rejected pre-RPC
      assert.equal(items[5].ok, false);
      if (!items[5].ok) {
        assert.ok(items[5].error instanceof TransactionSubmissionError);
        assert.equal(items[5].error.kind, "rejected");
        assert.match(items[5].error.message, /not signed/);
      }

      // 6: fee-bump -> rejected pre-RPC
      assert.equal(items[6].ok, false);
      if (!items[6].ok) {
        assert.ok(items[6].error instanceof TransactionSubmissionError);
        assert.equal(items[6].error.kind, "rejected");
        assert.match(items[6].error.message, /Fee-bump envelopes are not supported/);
      }

      // 7: corrupt XDR -> Error
      assert.equal(items[7].ok, false);
      if (!items[7].ok) {
        assert.match(items[7].error.message, /Invalid transaction XDR/);
      }

      // 8: wrong-network envelope rejected by RPC
      assert.equal(items[8].ok, false);
      if (!items[8].ok) {
        assert.ok(items[8].error instanceof TransactionSubmissionError);
        assert.equal(items[8].error.kind, "rejected");
      }
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
