import assert from "node:assert";
import { describe, test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import { Keypair, scValToNative, xdr } from "@stellar/stellar-sdk";
import {
  buildAcceptSettlementCall,
  buildProposeSettlementCall,
  validateMutualSettlementBps,
} from "./transaction";
import {
  MutualSettlementPanel,
  canAcceptSettlementProposal,
} from "../components/MutualSettlementPanel";
import {
  DEFAULT_TESTNET_CONTRACT_ID,
  DEFAULT_TESTNET_PASSPHRASE,
  DEFAULT_TESTNET_RPC_URL,
} from "./config";

describe("Mutual dispute settlement helpers & panel (#323)", () => {
  const payer = Keypair.random().publicKey();
  const beneficiary = Keypair.random().publicKey();

  test("validateMutualSettlementBps validates 0..10000 integer basis points", () => {
    assert.deepStrictEqual(validateMutualSettlementBps(0), {
      valid: true,
      beneficiaryBps: 10_000,
    });
    assert.deepStrictEqual(validateMutualSettlementBps(6500), {
      valid: true,
      beneficiaryBps: 3500,
    });
    assert.deepStrictEqual(validateMutualSettlementBps(10_000), {
      valid: true,
      beneficiaryBps: 0,
    });

    assert.strictEqual(validateMutualSettlementBps(-1).valid, false);
    assert.strictEqual(validateMutualSettlementBps(10_001).valid, false);
    assert.strictEqual(validateMutualSettlementBps(50.5).valid, false);
    assert.strictEqual(validateMutualSettlementBps(Number.NaN).valid, false);
  });

  test("buildProposeSettlementCall constructs propose_settlement_by with 3 ScVal arguments", () => {
    const op = buildProposeSettlementCall(
      DEFAULT_TESTNET_CONTRACT_ID,
      42n,
      payer,
      7000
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
    assert.strictEqual(hostFn.functionName.toString("utf8"), "propose_settlement_by");
    assert.strictEqual(hostFn.args.length, 3);
    assert.strictEqual(scValToNative(hostFn.args[0]), 42n);
    assert.strictEqual(scValToNative(hostFn.args[1]), payer);
    assert.strictEqual(scValToNative(hostFn.args[2]), 7000);

    assert.throws(
      () => buildProposeSettlementCall(DEFAULT_TESTNET_CONTRACT_ID, -1n, payer, 5000),
      /negative/
    );
    assert.throws(
      () => buildProposeSettlementCall(DEFAULT_TESTNET_CONTRACT_ID, 1n, "BAD", 5000),
      /Invalid caller/
    );
    assert.throws(
      () => buildProposeSettlementCall(DEFAULT_TESTNET_CONTRACT_ID, 1n, payer, 12000),
      /between 0 and 10,000/
    );
  });

  test("buildAcceptSettlementCall constructs accept_settlement_by with 2 ScVal arguments", () => {
    const op = buildAcceptSettlementCall(
      DEFAULT_TESTNET_CONTRACT_ID,
      42n,
      beneficiary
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
    assert.strictEqual(hostFn.functionName.toString("utf8"), "accept_settlement_by");
    assert.strictEqual(hostFn.args.length, 2);
    assert.strictEqual(scValToNative(hostFn.args[0]), 42n);
    assert.strictEqual(scValToNative(hostFn.args[1]), beneficiary);

    assert.throws(
      () => buildAcceptSettlementCall("BAD_CONTRACT", 1n, beneficiary),
      /Invalid contract ID/
    );
    assert.throws(
      () => buildAcceptSettlementCall(DEFAULT_TESTNET_CONTRACT_ID, -5n, beneficiary),
      /negative/
    );
  });

  test("canAcceptSettlementProposal enforces counterparty-only acceptance", () => {
    const proposal = { proposer: payer, payerBps: 5500 };
    assert.strictEqual(canAcceptSettlementProposal(null, beneficiary), false);
    assert.strictEqual(canAcceptSettlementProposal(proposal, payer), false);
    assert.strictEqual(canAcceptSettlementProposal(proposal, "INVALID"), false);
    assert.strictEqual(canAcceptSettlementProposal(proposal, beneficiary), true);
  });

  test("MutualSettlementPanel renders DisputeSlider and pending proposal state in SSR", () => {
    const html = renderToStaticMarkup(
      React.createElement(MutualSettlementPanel, {
        escrowId: "12",
        contractId: DEFAULT_TESTNET_CONTRACT_ID,
        rpcUrl: DEFAULT_TESTNET_RPC_URL,
        networkPassphrase: DEFAULT_TESTNET_PASSPHRASE,
        payerAddress: payer,
        beneficiaryAddress: beneficiary,
        isDisputed: true,
        initialProposal: { proposer: payer, payerBps: 4500 },
      })
    );
    assert.ok(html.includes('data-testid="mutual-settlement-panel"'));
    assert.ok(html.includes('data-testid="pending-settlement-proposal"'));
    assert.ok(html.includes("45.00%"));
    assert.ok(html.includes("55.00%"));
    assert.ok(html.includes("Propose Mutual Settlement"));
    assert.ok(html.includes("Accept Pending Settlement"));
  });

  test("MutualSettlementPanel enables Accept only for counterparty in JSDOM", async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "https://localhost:3000/escrow/12",
    });
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;
    const prevSelf = (globalThis as { self?: unknown }).self;
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, self: dom.window });
    const { createRoot } = await import("react-dom/client");
    const { act } = await import("react");

    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          React.createElement(MutualSettlementPanel, {
            escrowId: "12",
            contractId: DEFAULT_TESTNET_CONTRACT_ID,
            rpcUrl: DEFAULT_TESTNET_RPC_URL,
            networkPassphrase: DEFAULT_TESTNET_PASSPHRASE,
            payerAddress: payer,
            beneficiaryAddress: beneficiary,
            isDisputed: true,
            initialProposal: { proposer: payer, payerBps: 4000 },
          })
        );
      });

      const acceptBtn = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Accept Pending Settlement")
      ) as HTMLButtonElement | undefined;
      assert.ok(acceptBtn);
      assert.strictEqual(acceptBtn.disabled, true);

      const input = container.querySelector("#mutual-settlement-caller") as HTMLInputElement;
      assert.ok(input);
      const nativeSetter = Object.getOwnPropertyDescriptor(
        dom.window.HTMLInputElement.prototype,
        "value"
      )?.set;

      await act(async () => {
        nativeSetter?.call(input, payer);
        input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
      assert.strictEqual(acceptBtn.disabled, true);
      assert.ok(container.textContent?.includes("Waiting for the counterparty"));

      await act(async () => {
        nativeSetter?.call(input, beneficiary);
        input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      });
      assert.strictEqual(acceptBtn.disabled, false);
    } finally {
      await act(async () => {
        root.unmount();
      });
      Object.assign(globalThis, { window: prevWin, document: prevDoc, self: prevSelf });
      dom.window.close();
    }
  });
});
