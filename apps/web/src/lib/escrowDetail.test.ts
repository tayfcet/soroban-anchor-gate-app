import assert from "node:assert";
import { describe, test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import { Keypair, nativeToScVal, xdr, rpc } from "@stellar/stellar-sdk";
import {
  buildGetEscrowContractCall,
  decodeOnChainEscrow,
  fetchOnChainEscrow,
  parseNumericEscrowId,
} from "./transaction";
import {
  buildInitialEscrowDetailState,
  formatTokenBaseUnits,
  resolveDemoEscrowFallback,
  useOnChainEscrowDetail,
} from "./escrowDetail";
import { EscrowDetailContent } from "../components/EscrowDetailView";
import {
  DEFAULT_TESTNET_CONTRACT_ID,
  DEFAULT_TESTNET_NATIVE_SAC,
  DEFAULT_TESTNET_PASSPHRASE,
} from "./config";

const waitTick = () => new Promise((resolve) => setTimeout(resolve, 25));

function makeScValEscrow(
  payer: string,
  beneficiary: string,
  token: string,
  amount: bigint,
  statusName: string,
  unlockTimestamp: bigint
): xdr.ScVal {
  const hashBytes = Buffer.from("ab".repeat(32), "hex");
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("amount"),
      val: nativeToScVal(amount, { type: "i128" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("beneficiary"),
      val: nativeToScVal(beneficiary, { type: "address" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("payer"),
      val: nativeToScVal(payer, { type: "address" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("profile_hash"),
      val: xdr.ScVal.scvBytes(hashBytes),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("status"),
      val: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(statusName)]),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("token"),
      val: nativeToScVal(token, { type: "address" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("unlock_timestamp"),
      val: nativeToScVal(unlockTimestamp, { type: "u64" }),
    }),
  ]);
}

describe("On-chain escrow detail loader (#322)", () => {
  const payer = Keypair.random().publicKey();
  const beneficiary = Keypair.random().publicKey();

  test("parseNumericEscrowId distinguishes numeric ids from demo ids", () => {
    assert.strictEqual(parseNumericEscrowId("42"), 42n);
    assert.strictEqual(parseNumericEscrowId(" 7 "), 7n);
    assert.strictEqual(parseNumericEscrowId("0"), null);
    assert.strictEqual(parseNumericEscrowId("E-001"), null);
    assert.strictEqual(parseNumericEscrowId("abc"), null);
  });

  test("buildGetEscrowContractCall encodes get_escrow(u64) operation", () => {
    const op = buildGetEscrowContractCall(DEFAULT_TESTNET_CONTRACT_ID, 12n);
    assert.strictEqual(op.body.type, "invokeHostFunction");
    assert.throws(() => buildGetEscrowContractCall("INVALID", 1n), /Invalid contract ID/);
    assert.throws(() => buildGetEscrowContractCall(DEFAULT_TESTNET_CONTRACT_ID, -1n), /negative/);
  });

  test("decodeOnChainEscrow decodes plain objects and ScVal records", () => {
    const plain = decodeOnChainEscrow(
      {
        payer,
        beneficiary,
        token: DEFAULT_TESTNET_NATIVE_SAC,
        amount: 25_000_000n,
        profile_hash: "cd".repeat(32),
        status: "Disbursed",
        unlock_timestamp: 1_900_000_000n,
      },
      "12"
    );
    assert.ok(plain);
    assert.strictEqual(plain.status, "Disbursed");
    assert.strictEqual(plain.amount, 25_000_000n);
    assert.strictEqual(plain.unlockTimestamp, 1_900_000_000n);

    const scv = makeScValEscrow(
      payer,
      beneficiary,
      DEFAULT_TESTNET_NATIVE_SAC,
      50_000_000n,
      "Disputed",
      1_900_001_000n
    );
    const decodedScv = decodeOnChainEscrow(scv, "99");
    assert.ok(decodedScv);
    assert.strictEqual(decodedScv.payer, payer);
    assert.strictEqual(decodedScv.beneficiary, beneficiary);
    assert.strictEqual(decodedScv.status, "Disputed");
    assert.strictEqual(decodedScv.amount, 50_000_000n);
    assert.strictEqual(decodeOnChainEscrow(null, "1"), null);
  });

  test("fetchOnChainEscrow returns decoded live record and surfaces RPC failures", async () => {
    const mockSuccessServer = {
      simulateTransaction: async () => ({
        id: "sim-1",
        latestLedger: 100,
        minResourceFee: "1000",
        transactionData: {},
        result: {
          retval: makeScValEscrow(
            payer,
            beneficiary,
            DEFAULT_TESTNET_NATIVE_SAC,
            123_450_000n,
            "Funded",
            1_900_002_000n
          ),
        },
        _parsed: true,
      }),
    } as unknown as Pick<rpc.Server, "simulateTransaction">;

    const record = await fetchOnChainEscrow(
      mockSuccessServer,
      DEFAULT_TESTNET_CONTRACT_ID,
      7n,
      DEFAULT_TESTNET_PASSPHRASE
    );
    assert.strictEqual(record.id, "7");
    assert.strictEqual(record.amount, 123_450_000n);
    assert.strictEqual(formatTokenBaseUnits(record.amount), "12.3450000");

    const mockErrorServer = {
      simulateTransaction: async () => ({
        id: "sim-err",
        latestLedger: 100,
        error: "Error(Contract, #4)",
      }),
    } as unknown as Pick<rpc.Server, "simulateTransaction">;

    await assert.rejects(
      () =>
        fetchOnChainEscrow(
          mockErrorServer,
          DEFAULT_TESTNET_CONTRACT_ID,
          7n,
          DEFAULT_TESTNET_PASSPHRASE
        ),
      /Error\(Contract, #4\)/
    );
  });

  test("buildInitialEscrowDetailState renders demo state immediately for E-001 and loading for numeric IDs", () => {
    const demo = buildInitialEscrowDetailState("E-001", DEFAULT_TESTNET_NATIVE_SAC);
    assert.strictEqual(demo.loading, false);
    assert.strictEqual(demo.source, "demo");

    const liveInit = buildInitialEscrowDetailState("42", DEFAULT_TESTNET_NATIVE_SAC);
    assert.strictEqual(liveInit.loading, true);
    assert.strictEqual(liveInit.source, "fallback");

    const htmlLoading = renderToStaticMarkup(
      React.createElement(EscrowDetailContent, {
        escrowId: "42",
        loading: true,
        source: "fallback",
        record: resolveDemoEscrowFallback("42"),
        tokenCode: "XLM",
        error: null,
        contractId: DEFAULT_TESTNET_CONTRACT_ID,
        networkPassphrase: DEFAULT_TESTNET_PASSPHRASE,
        onRetry: () => {},
      })
    );
    assert.ok(htmlLoading.includes('data-testid="escrow-loading-skeleton"'));

    const htmlDemo = renderToStaticMarkup(
      React.createElement(EscrowDetailContent, {
        escrowId: "E-001",
        loading: false,
        source: "demo",
        record: resolveDemoEscrowFallback("E-001"),
        tokenCode: "XLM",
        error: null,
        contractId: DEFAULT_TESTNET_CONTRACT_ID,
        networkPassphrase: DEFAULT_TESTNET_PASSPHRASE,
        onRetry: () => {},
      })
    );
    assert.ok(htmlDemo.includes("Mock / Demo Data"));
    assert.ok(htmlDemo.includes('data-testid="escrow-timeline"'));
    assert.ok(htmlDemo.includes("Refund Lock Expiration"));
    assert.ok(htmlDemo.includes("Scan to pay from mobile wallet"));
    assert.ok(htmlDemo.includes("Escrow Settlement Receipt"));
  });

  test("useOnChainEscrowDetail loads live state in JSDOM and retries cleanly after failure", async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "https://localhost:3000/escrow/15",
    });
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;
    const prevSelf = (globalThis as { self?: unknown }).self;
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, self: dom.window });
    const { createRoot } = await import("react-dom/client");
    const { act } = await import("react");

    let calls = 0;
    const server = {
      simulateTransaction: async () => {
        calls += 1;
        if (calls === 1) {
          throw new Error("RPC network down");
        }
        return {
          id: "sim-ok",
          latestLedger: 200,
          minResourceFee: "500",
          transactionData: {},
          result: {
            retval: makeScValEscrow(
              payer,
              beneficiary,
              DEFAULT_TESTNET_NATIVE_SAC,
              99_000_000n,
              "Disbursed",
              1_900_005_000n
            ),
          },
          _parsed: true,
        };
      },
    } as unknown as Pick<rpc.Server, "simulateTransaction">;

    function Harness() {
      const detail = useOnChainEscrowDetail("15", {
        server,
        contractId: DEFAULT_TESTNET_CONTRACT_ID,
        networkPassphrase: DEFAULT_TESTNET_PASSPHRASE,
        nativeSacTokenAddress: DEFAULT_TESTNET_NATIVE_SAC,
      });
      return React.createElement(EscrowDetailContent, {
        escrowId: "15",
        loading: detail.loading,
        source: detail.source,
        record: detail.record,
        tokenCode: detail.tokenCode,
        error: detail.error,
        contractId: DEFAULT_TESTNET_CONTRACT_ID,
        networkPassphrase: DEFAULT_TESTNET_PASSPHRASE,
        onRetry: detail.retry,
      });
    }

    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(React.createElement(Harness));
        await waitTick();
      });
      assert.ok(container.textContent?.includes("RPC network down"));
      assert.ok(container.textContent?.includes("Demo Fallback (RPC Offline)"));

      const retryBtn = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Retry RPC")
      );
      assert.ok(retryBtn);

      await act(async () => {
        retryBtn.click();
        await waitTick();
      });

      assert.ok(container.textContent?.includes("Live On-Chain State"));
      assert.ok(container.textContent?.includes("9.9000000 XLM"));
      assert.strictEqual(calls, 2);
    } finally {
      await act(async () => {
        root.unmount();
      });
      Object.assign(globalThis, { window: prevWin, document: prevDoc, self: prevSelf });
      dom.window.close();
    }
  });
});
