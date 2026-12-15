import assert from "node:assert";
import { test, describe } from "node:test";
import { Address, Keypair, scValToNative, xdr } from "@stellar/stellar-sdk";
import {
  DEFAULT_BUMP_THRESHOLD_LEDGERS,
  LEDGERS_PER_DAY,
  SECONDS_PER_LEDGER,
  buildEscrowLedgerKey,
  inspectEscrowTTL,
} from "./ttl";

const contractId = "CBIHLECKLMXYK6FPHSGGVYF6AHNFRHR3T5EIFIS3PFQDFKDQWNR25PHT";
const config = {
  contractId,
  rpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: "Test SDF Network ; September 2015",
};
const mockServer = (entries: unknown[], latestLedger: number) => ({
  getLedgerEntries: async () => ({ entries, latestLedger }),
}) as never;

describe("inspectEscrowTTL", () => {
  test("returns remaining ledgers and days without bump", async () => {
    const info = await inspectEscrowTTL(1n, {
      config,
      server: mockServer([{ liveUntilLedgerSeq: 1000 + 2 * LEDGERS_PER_DAY + 100_000 }], 1000),
    });
    assert.strictEqual(info.remainingLedgers, 2 * LEDGERS_PER_DAY + 100_000);
    assert.ok(Math.abs(info.remainingDays - (2 + 100_000 / LEDGERS_PER_DAY)) < 1e-9);
    assert.strictEqual(info.needsBump, false);
  });

  test("recommends bump at the threshold boundary", async () => {
    const info = await inspectEscrowTTL(1n, {
      config,
      server: mockServer([{ liveUntilLedgerSeq: 100_500 }], 500),
    });
    assert.strictEqual(info.remainingLedgers, 100_000);
    assert.strictEqual(info.needsBump, true);
    assert.match(info.recommendation, /Bump recommended/);
  });

  test("honours a custom threshold and clamps expired to zero", async () => {
    const info = await inspectEscrowTTL(2n, {
      config,
      bumpThresholdLedgers: 10,
      server: mockServer([{ liveUntilLedgerSeq: 90 }], 100),
    });
    assert.strictEqual(info.remainingLedgers, 0);
    assert.strictEqual(info.needsBump, true);
  });

  test("throws when the entry is missing", async () => {
    await assert.rejects(
      inspectEscrowTTL(3n, { config, server: mockServer([], 10) }),
      /not found or already expired/
    );
  });

  test("rejects negative ids, bad threshold and bad config", async () => {
    const server = mockServer([], 1);
    await assert.rejects(inspectEscrowTTL(-1n, { config, server }), /negative/);
    await assert.rejects(
      inspectEscrowTTL(1n, { config, server, bumpThresholdLedgers: -1 }),
      /non-negative/
    );
    await assert.rejects(
      inspectEscrowTTL(1n, { config: { ...config, contractId: Keypair.random().publicKey() }, server })
    );
  });

  test("builds a persistent contract-data key", () => {
    const key = buildEscrowLedgerKey(contractId, 7n);
    assert.strictEqual(key.type, "contractData");
    if (key.type !== "contractData") throw new Error("unexpected ledger key");
    assert.strictEqual(
      key.contractData.durability.name,
      xdr.ContractDataDurability.persistent.name
    );
    assert.strictEqual(
      Address.fromScAddress(key.contractData.contract).toString(),
      contractId
    );
    assert.deepStrictEqual(scValToNative(key.contractData.key), ["Escrow", 7n]);
  });

  test("handles exact threshold boundaries (threshold + 1, threshold, threshold - 1)", async () => {
    const currentLedger = 10_000;

    // threshold + 1 -> active, no bump required
    const aboveThreshold = await inspectEscrowTTL(10n, {
      config,
      server: mockServer(
        [{ liveUntilLedgerSeq: currentLedger + DEFAULT_BUMP_THRESHOLD_LEDGERS + 1 }],
        currentLedger
      ),
    });
    assert.strictEqual(aboveThreshold.escrowId, 10n);
    assert.strictEqual(
      aboveThreshold.liveUntilLedger,
      currentLedger + DEFAULT_BUMP_THRESHOLD_LEDGERS + 1
    );
    assert.strictEqual(aboveThreshold.currentLedger, currentLedger);
    assert.strictEqual(
      aboveThreshold.remainingLedgers,
      DEFAULT_BUMP_THRESHOLD_LEDGERS + 1
    );
    assert.strictEqual(aboveThreshold.needsBump, false);
    assert.strictEqual(aboveThreshold.recommendation, "No bump required");

    // exact threshold -> needs bump
    const atThreshold = await inspectEscrowTTL(10n, {
      config,
      server: mockServer(
        [{ liveUntilLedgerSeq: currentLedger + DEFAULT_BUMP_THRESHOLD_LEDGERS }],
        currentLedger
      ),
    });
    assert.strictEqual(atThreshold.remainingLedgers, DEFAULT_BUMP_THRESHOLD_LEDGERS);
    assert.strictEqual(atThreshold.needsBump, true);
    assert.strictEqual(
      atThreshold.recommendation,
      `Bump recommended: only 100000 ledgers (~${(
        (100_000 * SECONDS_PER_LEDGER) /
        86_400
      ).toFixed(1)} days) remain`
    );

    // threshold - 1 -> needs bump
    const belowThreshold = await inspectEscrowTTL(10n, {
      config,
      server: mockServer(
        [{ liveUntilLedgerSeq: currentLedger + DEFAULT_BUMP_THRESHOLD_LEDGERS - 1 }],
        currentLedger
      ),
    });
    assert.strictEqual(
      belowThreshold.remainingLedgers,
      DEFAULT_BUMP_THRESHOLD_LEDGERS - 1
    );
    assert.strictEqual(belowThreshold.needsBump, true);
    assert.match(belowThreshold.recommendation, /^Bump recommended: only 99999 ledgers/);
  });

  test("detects imminent expiry (1 ledger) vs exact expiry (0 ledgers) vs archived/expired", async () => {
    const currentLedger = 250_000;

    // Imminent: 1 ledger remaining
    const imminent = await inspectEscrowTTL(11n, {
      config,
      server: mockServer([{ liveUntilLedgerSeq: currentLedger + 1 }], currentLedger),
    });
    assert.strictEqual(imminent.remainingLedgers, 1);
    assert.strictEqual(imminent.remainingDays, SECONDS_PER_LEDGER / 86_400);
    assert.strictEqual(imminent.needsBump, true);
    assert.strictEqual(
      imminent.recommendation,
      "Bump recommended: only 1 ledgers (~0.0 days) remain"
    );

    // Exact expiry: liveUntil === currentLedger
    const exactExpiry = await inspectEscrowTTL(11n, {
      config,
      server: mockServer([{ liveUntilLedgerSeq: currentLedger }], currentLedger),
    });
    assert.strictEqual(exactExpiry.liveUntilLedger, currentLedger);
    assert.strictEqual(exactExpiry.currentLedger, currentLedger);
    assert.strictEqual(exactExpiry.remainingLedgers, 0);
    assert.strictEqual(exactExpiry.remainingDays, 0);
    assert.strictEqual(exactExpiry.needsBump, true);
    assert.strictEqual(
      exactExpiry.recommendation,
      "Bump recommended: only 0 ledgers (~0.0 days) remain"
    );

    // Archived / past expiry: liveUntil < currentLedger clamps to 0
    for (const staleLiveUntil of [currentLedger - 1, 1, 0]) {
      const expired = await inspectEscrowTTL(11n, {
        config,
        server: mockServer([{ liveUntilLedgerSeq: staleLiveUntil }], currentLedger),
      });
      assert.strictEqual(expired.liveUntilLedger, staleLiveUntil);
      assert.strictEqual(expired.currentLedger, currentLedger);
      assert.strictEqual(expired.remainingLedgers, 0);
      assert.strictEqual(expired.remainingDays, 0);
      assert.strictEqual(expired.needsBump, true);
      assert.strictEqual(
        expired.recommendation,
        "Bump recommended: only 0 ledgers (~0.0 days) remain"
      );
    }
  });

  test("handles custom thresholds (0 and LEDGERS_PER_DAY) and large ledger sequences", async () => {
    // Threshold = 0: 1 ledger remaining does NOT need bump, 0 ledgers DOES need bump
    const zeroThreshOneLeft = await inspectEscrowTTL(20n, {
      config,
      bumpThresholdLedgers: 0,
      server: mockServer([{ liveUntilLedgerSeq: 50_000_001 }], 50_000_000),
    });
    assert.strictEqual(zeroThreshOneLeft.remainingLedgers, 1);
    assert.strictEqual(zeroThreshOneLeft.needsBump, false);
    assert.strictEqual(zeroThreshOneLeft.recommendation, "No bump required");

    const zeroThreshExpired = await inspectEscrowTTL(20n, {
      config,
      bumpThresholdLedgers: 0,
      server: mockServer([{ liveUntilLedgerSeq: 50_000_000 }], 50_000_000),
    });
    assert.strictEqual(zeroThreshExpired.remainingLedgers, 0);
    assert.strictEqual(zeroThreshExpired.needsBump, true);
    assert.strictEqual(
      zeroThreshExpired.recommendation,
      "Bump recommended: only 0 ledgers (~0.0 days) remain"
    );

    // Threshold = LEDGERS_PER_DAY (1 day = 17,280 ledgers) at large ledger height 50_000_000
    const oneDayAbove = await inspectEscrowTTL(21n, {
      config,
      bumpThresholdLedgers: LEDGERS_PER_DAY,
      server: mockServer(
        [{ liveUntilLedgerSeq: 50_000_000 + LEDGERS_PER_DAY + 1 }],
        50_000_000
      ),
    });
    assert.strictEqual(oneDayAbove.remainingLedgers, LEDGERS_PER_DAY + 1);
    assert.strictEqual(oneDayAbove.needsBump, false);
    assert.strictEqual(oneDayAbove.recommendation, "No bump required");

    const oneDayExact = await inspectEscrowTTL(21n, {
      config,
      bumpThresholdLedgers: LEDGERS_PER_DAY,
      server: mockServer(
        [{ liveUntilLedgerSeq: 50_000_000 + LEDGERS_PER_DAY }],
        50_000_000
      ),
    });
    assert.strictEqual(oneDayExact.remainingLedgers, LEDGERS_PER_DAY);
    assert.strictEqual(oneDayExact.remainingDays, 1);
    assert.strictEqual(oneDayExact.needsBump, true);
    assert.strictEqual(
      oneDayExact.recommendation,
      "Bump recommended: only 17280 ledgers (~1.0 days) remain"
    );

    // Large ledger height past expiry
    const largeExpired = await inspectEscrowTTL(22n, {
      config,
      bumpThresholdLedgers: LEDGERS_PER_DAY,
      server: mockServer([{ liveUntilLedgerSeq: 49_999_990 }], 50_000_000),
    });
    assert.strictEqual(largeExpired.remainingLedgers, 0);
    assert.strictEqual(largeExpired.remainingDays, 0);
    assert.strictEqual(largeExpired.needsBump, true);
  });

  test("rejects missing liveUntilLedgerSeq, non-integer thresholds, and invalid configs", async () => {
    await assert.rejects(
      inspectEscrowTTL(4n, {
        config,
        server: mockServer([{}], 1000),
      }),
      /Escrow 4 not found or already expired/
    );
    await assert.rejects(
      inspectEscrowTTL(5n, {
        config,
        server: mockServer([{ liveUntilLedgerSeq: undefined }], 1000),
      }),
      /Escrow 5 not found or already expired/
    );
    await assert.rejects(
      inspectEscrowTTL(5n, {
        config,
        server: { getLedgerEntries: async () => ({ latestLedger: 1000 }) } as never,
      }),
      /Escrow 5 not found or already expired/
    );

    for (const badThreshold of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await assert.rejects(
        inspectEscrowTTL(1n, {
          config,
          bumpThresholdLedgers: badThreshold,
          server: mockServer([{ liveUntilLedgerSeq: 2000 }], 1000),
        }),
        /bumpThresholdLedgers must be a non-negative integer/
      );
    }

    await assert.rejects(
      inspectEscrowTTL(1n, {
        config: { ...config, rpcUrl: "not-a-url" },
        server: mockServer([{ liveUntilLedgerSeq: 2000 }], 1000),
      }),
      /RPC URL/
    );
    await assert.rejects(
      inspectEscrowTTL(1n, {
        config: { ...config, networkPassphrase: "  " },
        server: mockServer([{ liveUntilLedgerSeq: 2000 }], 1000),
      }),
      /Network passphrase cannot be empty/
    );
    assert.throws(() => buildEscrowLedgerKey("INVALID", 1n));

    // Boundary escrowId = 0n is accepted
    const zeroId = await inspectEscrowTTL(0n, {
      config,
      server: mockServer([{ liveUntilLedgerSeq: 200_000 }], 1000),
    });
    assert.strictEqual(zeroId.escrowId, 0n);
    assert.strictEqual(zeroId.needsBump, false);
  });
});
