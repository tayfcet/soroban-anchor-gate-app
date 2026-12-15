import assert from "node:assert";
import { describe, test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import { Account, Keypair, SorobanDataBuilder, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import { buildStellarExpertTxUrl, extractSignedTxXdr } from "./transaction";
import { DisputesWorkspace } from "../components/DisputesWorkspace";
import { DEFAULT_TESTNET_PASSPHRASE } from "./config";

const waitTick = () => new Promise((resolve) => setTimeout(resolve, 35));

describe("Disputes Freighter & Soroban RPC submission (#321)", () => {
  test("extractSignedTxXdr handles string, Freighter object, and errors", () => {
    assert.strictEqual(extractSignedTxXdr("  AAAA==  "), "AAAA==");
    assert.strictEqual(extractSignedTxXdr({ signedTxXdr: "BBBB==" }), "BBBB==");
    assert.throws(
      () => extractSignedTxXdr({ error: { message: "User declined access" } }),
      /User declined access/
    );
    assert.throws(() => extractSignedTxXdr({}), /did not return a signed transaction/);
  });

  test("buildStellarExpertTxUrl builds correct network explorer links", () => {
    assert.strictEqual(
      buildStellarExpertTxUrl("abc123", DEFAULT_TESTNET_PASSPHRASE),
      "https://stellar.expert/explorer/testnet/tx/abc123"
    );
    assert.strictEqual(
      buildStellarExpertTxUrl("abc123", "Public Global Stellar Network ; September 2015"),
      "https://stellar.expert/explorer/public/tx/abc123"
    );
  });

  test("DisputesWorkspace renders Connect Freighter button in SSR", () => {
    const html = renderToStaticMarkup(React.createElement(DisputesWorkspace));
    assert.ok(html.includes("Arbiter Dispute Resolution"));
    assert.ok(html.includes("Connect Freighter"));
    assert.ok(html.includes("Execute Settlement"));
  });

  test("DisputesWorkspace gates Freighter behind SimulationModal and links tx hash on confirmation", async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "https://localhost:3000/disputes",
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

    const arbiter = Keypair.random().publicKey();
    const dummyTx = new TransactionBuilder(new Account(arbiter, "100"), {
      fee: "100",
      networkPassphrase: DEFAULT_TESTNET_PASSPHRASE,
    })
      .setTimeout(30)
      .build();

    let simShouldFail = true;
    let signCalls = 0;
    const mockServer = {
      getAccount: async () => new Account(arbiter, "100"),
      simulateTransaction: async () => {
        if (simShouldFail) {
          return {
            id: "sim-fail",
            latestLedger: 200,
            error: "Error(Contract, #3)",
          };
        }
        return {
          id: "sim-ok",
          latestLedger: 201,
          minResourceFee: "2500",
          transactionData: new SorobanDataBuilder()
            .setResources(2_000_000, 1024, 256)
            .setResourceFee("2500"),
          result: {
            auth: [],
            retval: xdr.ScVal.scvVoid(),
          },
          events: [],
          _parsed: true,
        };
      },
      sendTransaction: async () => ({
        status: "PENDING",
        hash: "fedcba9876543210",
      }),
      getTransaction: async () => ({
        status: "SUCCESS",
        latestLedger: 210,
        createdAt: 1_900_000_000,
      }),
    } as unknown as rpc.Server;

    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          React.createElement(DisputesWorkspace, {
            walletDeps: {
              isConnected: async () => ({ isConnected: true }),
              getAddress: async () => ({ address: arbiter }),
              requestAccess: async () => ({ address: arbiter }),
              getNetworkDetails: async () => ({
                networkPassphrase: DEFAULT_TESTNET_PASSPHRASE,
              }),
              signTransaction: async () => {
                signCalls += 1;
                return { signedTxXdr: dummyTx.toXDR(), signerAddress: arbiter };
              },
              createServer: () => mockServer,
            },
          })
        );
        await waitTick();
      });

      const arbiterInput = container.querySelector("#arbiter-address") as HTMLInputElement;
      assert.strictEqual(arbiterInput.value, arbiter);

      const submitBtn = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Execute Settlement")
      ) as HTMLButtonElement;
      assert.ok(submitBtn);

      // 1. Failing simulation opens SimulationModal in reverted state and never calls signTransaction
      await act(async () => {
        submitBtn.click();
        await waitTick();
      });

      assert.ok(container.querySelector('[data-testid="simulation-revert"]'));
      assert.strictEqual(signCalls, 0);

      // Close modal
      const closeBtn = Array.from(container.querySelectorAll('[data-testid="simulation-modal"] button')).find(
        (b) => b.textContent?.includes("Close")
      ) as HTMLButtonElement;
      await act(async () => {
        closeBtn.click();
      });

      // 2. Successful simulation -> SimulationModal ready -> Continue to wallet signature -> Stellar Expert link
      simShouldFail = false;
      await act(async () => {
        submitBtn.click();
        await waitTick();
      });

      assert.ok(container.querySelector('[data-testid="simulation-breakdown"]'));
      const confirmBtn = Array.from(container.querySelectorAll('[data-testid="simulation-modal"] button')).find(
        (b) => b.textContent?.includes("Continue to wallet signature")
      ) as HTMLButtonElement;
      assert.ok(confirmBtn);

      await act(async () => {
        confirmBtn.click();
        await waitTick();
        await waitTick();
      });

      assert.strictEqual(signCalls, 1);
      const expertLink = container.querySelector('[data-testid="disputes-stellar-expert-link"]') as HTMLAnchorElement | null;
      assert.ok(expertLink);
      assert.strictEqual(
        expertLink.getAttribute("href"),
        "https://stellar.expert/explorer/testnet/tx/fedcba9876543210"
      );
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
