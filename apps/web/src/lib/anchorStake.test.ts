import assert from "node:assert";
import { describe, test } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import axe from "axe-core";
import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  ANCHOR_STAKE_COOLDOWN_SECS,
  buildGetAnchorStakeCall,
  decodeAnchorStake,
  evaluateAnchorStakeStatus,
  formatStakeBaseUnits,
} from "./transaction";
import { AnchorStakeBadge } from "../components/AnchorStakeBadge";

const CONTRACT_ID = "CBIHLECKLMXYK6FPHSGGVYF6AHNFRHR3T5EIFIS3PFQDFKDQWNR25PHT";
const TOKEN_ID = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

describe("AnchorStake decoding & collateral evaluation", () => {
  test("buildGetAnchorStakeCall builds valid Soroban contract operation and rejects bad addresses", () => {
    const anchor = Keypair.random().publicKey();
    const op = buildGetAnchorStakeCall(CONTRACT_ID, anchor);
    assert.ok(op instanceof xdr.Operation);

    assert.throws(() => buildGetAnchorStakeCall("BAD", anchor), /Invalid contract ID/);
    assert.throws(() => buildGetAnchorStakeCall(CONTRACT_ID, "BAD"), /Invalid anchor address/);
  });

  test("decodeAnchorStake decodes native objects and real Soroban ScVal structs", () => {
    const native = decodeAnchorStake({
      token: TOKEN_ID,
      amount: 2_500_000_000n,
      staked_at: 1_700_000_000n,
    });
    assert.deepStrictEqual(native, {
      token: TOKEN_ID,
      amount: 2_500_000_000n,
      stakedAt: 1_700_000_000n,
    });

    const scVal = nativeToScVal({
      token: new Address(TOKEN_ID),
      amount: 750_000_000n,
      staked_at: 1_700_000_500n,
    });
    const decodedSc = decodeAnchorStake(scVal);
    assert.deepStrictEqual(decodedSc, {
      token: TOKEN_ID,
      amount: 750_000_000n,
      stakedAt: 1_700_000_500n,
    });
  });

  test("decodeAnchorStake returns null for null, zero-stake, or malformed payloads", () => {
    assert.strictEqual(decodeAnchorStake(null), null);
    assert.strictEqual(decodeAnchorStake(undefined), null);
    assert.strictEqual(
      decodeAnchorStake({ token: TOKEN_ID, amount: 0n, staked_at: 100n }),
      null
    );
    assert.strictEqual(
      decodeAnchorStake({ token: "INVALID", amount: 100n, staked_at: 100n }),
      null
    );
    assert.strictEqual(
      decodeAnchorStake({ token: TOKEN_ID, amount: -5n, staked_at: 100n }),
      null
    );
  });

  test("evaluateAnchorStakeStatus distinguishes active stake, cooldown-elapsed, and unbonded states", () => {
    const unbonded = evaluateAnchorStakeStatus(null, 1_700_000_000n);
    assert.strictEqual(unbonded.status, "unbonded");
    assert.strictEqual(unbonded.isBonded, false);
    assert.strictEqual(unbonded.amount, 0n);

    const record = {
      token: TOKEN_ID,
      amount: 10_000_000_000n,
      stakedAt: 1_700_000_000n,
    };

    const active = evaluateAnchorStakeStatus(record, 1_700_000_000n + 3600n);
    assert.strictEqual(active.status, "active");
    assert.strictEqual(active.isBonded, true);
    assert.strictEqual(active.cooldownRemainingSecs, ANCHOR_STAKE_COOLDOWN_SECS - 3600n);

    const elapsed = evaluateAnchorStakeStatus(
      record,
      1_700_000_000n + ANCHOR_STAKE_COOLDOWN_SECS
    );
    assert.strictEqual(elapsed.status, "cooldown-elapsed");
    assert.strictEqual(elapsed.isBonded, true);
    assert.strictEqual(elapsed.cooldownRemainingSecs, 0n);
  });

  test("formatStakeBaseUnits formats 7-decimal amounts without precision loss", () => {
    assert.strictEqual(formatStakeBaseUnits(10_000_000_000n), "1000");
    assert.strictEqual(formatStakeBaseUnits(12_345_000n), "1.2345");
    assert.strictEqual(formatStakeBaseUnits(0n), "0");
  });
});

describe("<AnchorStakeBadge /> rendering & lookup flow", () => {
  test("renders Bonded Collateral vs Unbonded badges via SSR", () => {
    const bondedHtml = renderToStaticMarkup(
      React.createElement(AnchorStakeBadge, {
        initialEvaluation: evaluateAnchorStakeStatus(
          { token: TOKEN_ID, amount: 5_000_000_000n, stakedAt: 1_700_000_000n },
          1_700_003_600n
        ),
      })
    );
    assert.ok(bondedHtml.includes("Bonded Collateral"));
    assert.ok(bondedHtml.includes("Staked: 500 tokens"));

    const unbondedHtml = renderToStaticMarkup(
      React.createElement(AnchorStakeBadge, {
        initialEvaluation: evaluateAnchorStakeStatus(null),
      })
    );
    assert.ok(unbondedHtml.includes("Unbonded"));
    assert.ok(unbondedHtml.includes("No active on-chain collateral found"));
  });

  test("looks up active vs unbonded anchor stake interactively and passes axe-core audit", async () => {
    const dom = new JSDOM('<!DOCTYPE html><html lang="en"><head><title>Stake</title></head><body><main><div id="root"></div></main></body></html>', {
      url: "http://localhost:3000/create",
    });
    const { window } = dom;
    const g = globalThis as Record<string, unknown>;
    const prev = {
      window: g.window,
      document: g.document,
      HTMLElement: g.HTMLElement,
      HTMLInputElement: g.HTMLInputElement,
      Node: g.Node,
      Event: g.Event,
      IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
    };

    Object.assign(globalThis, {
      window,
      document: window.document,
      HTMLElement: window.HTMLElement,
      HTMLInputElement: window.HTMLInputElement,
      Node: window.Node,
      Event: window.Event,
      IS_REACT_ACT_ENVIRONMENT: true,
    });

    const { createRoot } = await import("react-dom/client");
    const { act } = await import("react");
    const container = window.document.getElementById("root")!;
    const root = createRoot(container);
    const bondedAddr = Keypair.random().publicKey();
    const unbondedAddr = Keypair.random().publicKey();

    try {
      await act(async () => {
        root.render(
          React.createElement(AnchorStakeBadge, {
            lookupStake: async (addr) => {
              if (addr === bondedAddr) {
                return evaluateAnchorStakeStatus(
                  { token: TOKEN_ID, amount: 2_000_000_000n, stakedAt: 1_700_000_000n },
                  1_700_010_000n
                );
              }
              return evaluateAnchorStakeStatus(null);
            },
          })
        );
      });

      const input = container.querySelector("input[type='text']") as HTMLInputElement;
      const form = container.querySelector("form")!;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      assert.ok(setter);

      // Invalid address validation
      await act(async () => {
        setter.call(input, "NOT_AN_ADDRESS");
        input.dispatchEvent(new window.Event("input", { bubbles: true }));
        input.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
      await act(async () => {
        form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
      });
      assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", /valid Stellar anchor address/);

      // Bonded anchor lookup
      await act(async () => {
        setter.call(input, bondedAddr);
        input.dispatchEvent(new window.Event("input", { bubbles: true }));
        input.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
      await act(async () => {
        form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
      });
      assert.strictEqual(container.querySelector('[data-testid="anchor-stake-pill"]')?.textContent?.trim(), "Bonded Collateral");
      assert.ok(container.textContent?.includes("Staked: 200 tokens"));

      // Axe audit
      const axeRes = await axe.run(container, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
        rules: { "color-contrast": { enabled: false } },
      });
      assert.deepStrictEqual(axeRes.violations, []);

      // Unbonded anchor lookup
      await act(async () => {
        setter.call(input, unbondedAddr);
        input.dispatchEvent(new window.Event("input", { bubbles: true }));
        input.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
      await act(async () => {
        form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
      });
      assert.strictEqual(container.querySelector('[data-testid="anchor-stake-pill"]')?.textContent?.trim(), "Unbonded");
    } finally {
      await act(async () => {
        root.unmount();
      });
      Object.assign(globalThis, prev);
      dom.window.close();
    }
  });
});
