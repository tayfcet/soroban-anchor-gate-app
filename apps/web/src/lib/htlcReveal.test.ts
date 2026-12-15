import assert from "node:assert";
import { describe, test } from "node:test";
import * as nodeCrypto from "node:crypto";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import { Account, Keypair, SorobanDataBuilder, TransactionBuilder, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import {
  buildReleaseWithPreimageCall,
  computePreimageSha256Hex,
  parsePreimageBytes,
  verifyPreimageHashlock,
} from "./transaction";
import { HtlcSecretRevealModal } from "../components/HtlcSecretRevealModal";
import {
  DEFAULT_TESTNET_CONTRACT_ID,
  DEFAULT_TESTNET_PASSPHRASE,
  DEFAULT_TESTNET_RPC_URL,
} from "./config";

const waitTick = () => new Promise((resolve) => setTimeout(resolve, 35));

describe("HTLC hashlock secret reveal (#324)", () => {
  const secret = "soroban-htlc-secret-2026";
  const expectedHash = nodeCrypto.createHash("sha256").update(secret, "utf8").digest("hex");

  test("parsePreimageBytes handles utf8 and hex and rejects invalid/empty inputs", () => {
    assert.strictEqual(Buffer.from(parsePreimageBytes("abc", "utf8")).toString("hex"), "616263");
    assert.strictEqual(Buffer.from(parsePreimageBytes("0x616263", "hex")).toString("utf8"), "abc");
    assert.throws(() => parsePreimageBytes("", "utf8"), /empty/);
    assert.throws(() => parsePreimageBytes("abc", "hex"), /even number/);
    assert.throws(() => parsePreimageBytes("zzzz", "hex"), /valid hexadecimal/);
  });

  test("verifyPreimageHashlock detects matching preimage and hashlock mismatch", async () => {
    const computed = await computePreimageSha256Hex(secret, "utf8");
    assert.strictEqual(computed, expectedHash);

    const matched = await verifyPreimageHashlock(secret, `0x${expectedHash.toUpperCase()}`, "utf8");
    assert.strictEqual(matched.matches, true);
    assert.strictEqual(matched.computedHashHex, expectedHash);

    const mismatched = await verifyPreimageHashlock("wrong-secret", expectedHash, "utf8");
    assert.strictEqual(mismatched.matches, false);
    assert.notStrictEqual(mismatched.computedHashHex, expectedHash);

    await assert.rejects(
      () => verifyPreimageHashlock(secret, "short-hex", "utf8"),
      /64-character SHA-256 hex digest/
    );
  });

  test("buildReleaseWithPreimageCall constructs release_with_preimage(u64, Bytes)", () => {
    const op = buildReleaseWithPreimageCall(
      DEFAULT_TESTNET_CONTRACT_ID,
      19n,
      secret,
      "utf8"
    );
    assert.strictEqual(op.body.type, "invokeHostFunction");
    const hostFn = (
      op as unknown as {
        body: {
          value: {
            hostFunction: {
              value: {
                functionName: Buffer;
                args: xdr.ScVal[];
              };
            };
          };
        };
      }
    ).body.value.hostFunction.value;
    assert.strictEqual(hostFn.functionName.toString("utf8"), "release_with_preimage");
    assert.strictEqual(hostFn.args.length, 2);
    assert.strictEqual(scValToNative(hostFn.args[0]), 19n);
    assert.strictEqual(Buffer.from(scValToNative(hostFn.args[1]) as Uint8Array).toString("utf8"), secret);

    assert.throws(
      () => buildReleaseWithPreimageCall("BAD_CONTRACT", 1n, secret),
      /Invalid contract ID/
    );
    assert.throws(
      () => buildReleaseWithPreimageCall(DEFAULT_TESTNET_CONTRACT_ID, -1n, secret),
      /negative/
    );
    assert.throws(
      () => buildReleaseWithPreimageCall(DEFAULT_TESTNET_CONTRACT_ID, 1n, ""),
      /empty/
    );
  });

  test("HtlcSecretRevealModal renders trigger and hashlock commitment in SSR", () => {
    const html = renderToStaticMarkup(
      React.createElement(HtlcSecretRevealModal, {
        escrowId: "19",
        expectedHashlockHex: expectedHash,
        contractId: DEFAULT_TESTNET_CONTRACT_ID,
        rpcUrl: DEFAULT_TESTNET_RPC_URL,
        networkPassphrase: DEFAULT_TESTNET_PASSPHRASE,
      })
    );
    assert.ok(html.includes('data-testid="htlc-reveal-card"'));
    assert.ok(html.includes("Reveal Hashlock Secret"));
    assert.ok(html.includes(expectedHash));
  });

  test("HtlcSecretRevealModal blocks Freighter signing on hashlock mismatch and submits on match in JSDOM", async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "https://localhost:3000/escrow/19",
    });
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;
    const prevSelf = (globalThis as { self?: unknown }).self;
    const prevHtmlEl = (globalThis as { HTMLElement?: unknown }).HTMLElement;
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      self: dom.window,
      HTMLElement: dom.window.HTMLElement,
    });
    const { createRoot } = await import("react-dom/client");
    const { act } = await import("react");

    const caller = Keypair.random().publicKey();
    let signCalls = 0;
    const dummyTx = new TransactionBuilder(new Account(caller, "100"), {
      fee: "100",
      networkPassphrase: DEFAULT_TESTNET_PASSPHRASE,
    })
      .setTimeout(30)
      .build();

    const mockServer = {
      getAccount: async () => new Account(caller, "100"),
      simulateTransaction: async () => ({
        id: "sim-htlc",
        latestLedger: 120,
        minResourceFee: "1000",
        transactionData: new SorobanDataBuilder()
          .setResources(1_000_000, 1024, 256)
          .setResourceFee("1000"),
        result: {
          auth: [],
          retval: xdr.ScVal.scvVoid(),
        },
        events: [],
        _parsed: true,
      }),
      sendTransaction: async () => ({ status: "PENDING", hash: "htlc_tx_hash_999" }),
      getTransaction: async () => ({ status: "SUCCESS", latestLedger: 125, createdAt: 1_900_000_000 }),
    } as unknown as rpc.Server;

    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          React.createElement(HtlcSecretRevealModal, {
            escrowId: "19",
            expectedHashlockHex: expectedHash,
            contractId: DEFAULT_TESTNET_CONTRACT_ID,
            rpcUrl: DEFAULT_TESTNET_RPC_URL,
            networkPassphrase: DEFAULT_TESTNET_PASSPHRASE,
            defaultOpen: true,
            walletDeps: {
              getNetworkDetails: async () => ({
                network: "TESTNET",
                networkUrl: DEFAULT_TESTNET_RPC_URL,
                networkPassphrase: DEFAULT_TESTNET_PASSPHRASE,
              }),
              signTransaction: async () => {
                signCalls += 1;
                return { signedTxXdr: dummyTx.toXDR(), signerAddress: caller };
              },
              server: mockServer,
            },
          })
        );
        await waitTick();
      });

      const callerInput = container.querySelector("#htlc-caller-address") as HTMLInputElement;
      const preimageInput = container.querySelector("#htlc-preimage-input") as HTMLInputElement;
      const submitBtn = container.querySelector('[data-testid="htlc-submit-btn"]') as HTMLButtonElement;
      const nativeSetter = Object.getOwnPropertyDescriptor(
        dom.window.HTMLInputElement.prototype,
        "value"
      )?.set;

      await act(async () => {
        nativeSetter?.call(callerInput, caller);
        callerInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
        nativeSetter?.call(preimageInput, "incorrect-secret");
        preimageInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
        await waitTick();
      });

      const mismatchAlert = container.querySelector('[data-testid="htlc-mismatch-warning"]');
      assert.ok(mismatchAlert);
      assert.strictEqual(submitBtn.disabled, true);

      const form = container.querySelector("form")!;
      await act(async () => {
        form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
        await waitTick();
      });
      assert.strictEqual(signCalls, 0);

      await act(async () => {
        nativeSetter?.call(preimageInput, secret);
        preimageInput.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
        await waitTick();
      });

      assert.ok(container.querySelector('[data-testid="htlc-match-confirmed"]'));
      assert.strictEqual(submitBtn.disabled, false);

      await act(async () => {
        submitBtn.click();
        await waitTick();
        await waitTick();
      });
      assert.strictEqual(container.querySelector('[data-testid="htlc-submit-error"]')?.textContent ?? "", "");
      assert.strictEqual(signCalls, 1);
      assert.ok(container.querySelector('[data-testid="htlc-release-success"]'));
    } finally {
      await act(async () => {
        root.unmount();
      });
      Object.assign(globalThis, {
        window: prevWin,
        document: prevDoc,
        self: prevSelf,
        HTMLElement: prevHtmlEl,
      });
      dom.window.close();
    }
  });
});
