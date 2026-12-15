import { test, describe } from "node:test";
import assert from "node:assert";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import axe from "axe-core";
import { Keypair } from "@stellar/stellar-sdk";
import {
  LAST_STEP,
  MAX_STREAM_DURATION_SECS,
  WizardState,
  computeStreamTotalDeposit,
  formatBaseUnits,
  initialWizardState,
  validateStep,
  wizardReducer,
} from "./wizard";
import { EscrowWizard } from "../components/wizard/EscrowWizard";

const TOKEN = "CBIHLECKLMXYK6FPHSGGVYF6AHNFRHR3T5EIFIS3PFQDFKDQWNR25PHT";
const filled = (over: Partial<WizardState> = {}): WizardState => ({
  ...initialWizardState(TOKEN),
  amount: "10",
  beneficiary: Keypair.random().publicKey(),
  routingInfo: "DE89370400440532013000",
  ...over,
});

describe("wizard step validation", () => {
  test("step 0 rejects bad token, zero/invalid amount and insufficient balance", () => {
    assert.match(validateStep(filled({ token: "nope" }), 0)!, /contract address/);
    assert.match(validateStep(filled({ amount: "0" }), 0)!, /greater than zero/);
    assert.ok(validateStep(filled({ amount: "abc" }), 0));
    assert.match(validateStep(filled({ balance: 99_999_999n }), 0)!, /balance/);
  });
  test("step 0 accepts amount equal to balance and unknown balance", () => {
    assert.strictEqual(validateStep(filled({ balance: 100_000_000n }), 0), null);
    assert.strictEqual(validateStep(filled({ balance: null }), 0), null);
  });
  test("step 1 validates recipient and routing", () => {
    assert.match(validateStep(filled({ beneficiary: "x" }), 1)!, /Recipient/);
    assert.match(validateStep(filled({ routingInfo: "  " }), 1)!, /required/);
    assert.strictEqual(validateStep(filled({ beneficiary: TOKEN }), 1), null);
  });
  test("step 2 bounds the lock duration", () => {
    for (const d of ["0", "366", "1.5", ""]) assert.ok(validateStep(filled({ lockDurationDays: d }), 2), d);
    for (const d of ["1", "365"]) assert.strictEqual(validateStep(filled({ lockDurationDays: d }), 2), null);
  });
});

describe("wizard reducer transitions", () => {
  test("next is blocked while the current step is invalid", () => {
    const s = initialWizardState(TOKEN);
    assert.strictEqual(wizardReducer(s, { type: "next" }).step, 0);
  });
  test("walks forward through all steps and stops at the last", () => {
    let s = filled();
    for (let i = 0; i < LAST_STEP; i++) s = wizardReducer(s, { type: "next" });
    assert.strictEqual(s.step, LAST_STEP);
    assert.strictEqual(wizardReducer(s, { type: "next" }).step, LAST_STEP);
  });
  test("back never goes below zero and preserves data", () => {
    let s = wizardReducer(filled(), { type: "next" });
    s = wizardReducer(s, { type: "back" });
    assert.strictEqual(s.step, 0);
    assert.strictEqual(s.amount, "10");
    assert.strictEqual(wizardReducer(s, { type: "back" }).step, 0);
  });
  test("goto forward requires earlier steps valid; backward always allowed", () => {
    assert.strictEqual(wizardReducer(initialWizardState(TOKEN), { type: "goto", step: 2 }).step, 0);
    assert.strictEqual(wizardReducer(filled(), { type: "goto", step: 3 }).step, 3);
    assert.strictEqual(wizardReducer(filled({ step: 3 }), { type: "goto", step: 0 }).step, 0);
    assert.strictEqual(wizardReducer(filled(), { type: "goto", step: 9 }).step, 0);
  });
  test("set and setBalance update fields", () => {
    let s = wizardReducer(initialWizardState(TOKEN), { type: "set", field: "amount", value: "5" });
    s = wizardReducer(s, { type: "setBalance", balance: 7n });
    assert.strictEqual(s.amount, "5");
    assert.strictEqual(s.balance, 7n);
  });
});

describe("payment stream mode validation & BigInt calculation", () => {
  test("computeStreamTotalDeposit computes ratePerSec * durationSecs exactly in BigInt", () => {
    assert.strictEqual(computeStreamTotalDeposit("0.0000001", "3600"), 3600n);
    assert.strictEqual(computeStreamTotalDeposit("2.5", "100"), 2_500_000_000n);
    assert.strictEqual(formatBaseUnits(2_500_000_000n), "250");
    assert.strictEqual(formatBaseUnits(3600n), "0.00036");
  });

  test("computeStreamTotalDeposit rejects zero, negative, fractional, or oversized durations", () => {
    assert.throws(() => computeStreamTotalDeposit("0", "60"), /greater than zero/);
    assert.throws(() => computeStreamTotalDeposit("-1", "60"));
    assert.throws(() => computeStreamTotalDeposit("1", "0"), /between 1 and/);
    assert.throws(() => computeStreamTotalDeposit("1", "12.5"), /whole number of seconds/);
    assert.throws(
      () => computeStreamTotalDeposit("1", String(MAX_STREAM_DURATION_SECS + 1)),
      /between 1 and/
    );
  });

  test("stream mode validates total deposit against available balance and allows empty routingInfo", () => {
    let s = wizardReducer(initialWizardState(TOKEN), { type: "setMode", mode: "stream" });
    s = wizardReducer(s, { type: "set", field: "streamRatePerSec", value: "0.5" });
    s = wizardReducer(s, { type: "set", field: "streamDurationSecs", value: "20" });
    assert.strictEqual(s.amount, "10");

    // Balance 9.9999999 tokens fails; 10 tokens passes
    s = wizardReducer(s, { type: "setBalance", balance: 99_999_999n });
    assert.match(validateStep(s, 0)!, /Total stream deposit exceeds/);

    s = wizardReducer(s, { type: "setBalance", balance: 100_000_000n });
    assert.strictEqual(validateStep(s, 0), null);

    // Step 1 in stream mode accepts empty bank IBAN when recipient is valid
    s = wizardReducer(s, { type: "set", field: "beneficiary", value: Keypair.random().publicKey() });
    assert.strictEqual(validateStep(s, 1), null);
    assert.strictEqual(validateStep(s, 2), null);
  });

  test("EscrowWizard switches to Payment Stream mode in JSDOM, updates BigInt total, and passes axe-core", async () => {
    const html = renderToStaticMarkup(
      React.createElement(EscrowWizard, {
        walletAddress: "",
        tokens: [{ label: "XLM", address: TOKEN }],
        fetchBalance: async () => null,
        simulate: async () => "ok",
        onSubmit: async () => undefined,
        busy: false,
        statusMessage: null,
      })
    );
    assert.ok(html.includes("Standard Escrow"));
    assert.ok(html.includes("Payment Stream (create_stream)"));

    const dom = new JSDOM('<!DOCTYPE html><html lang="en"><head><title>Wizard</title></head><body><main><div id="root"></div></main></body></html>', {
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

    try {
      await act(async () => {
        root.render(
          React.createElement(EscrowWizard, {
            walletAddress: Keypair.random().publicKey(),
            tokens: [{ label: "XLM", address: TOKEN }],
            fetchBalance: async () => 5_000_000_000n,
            simulate: async () => "ok",
            onSubmit: async () => undefined,
            busy: false,
            statusMessage: null,
          })
        );
      });

      const streamBtn = [...container.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Payment Stream")
      )!;
      await act(async () => {
        streamBtn.click();
      });

      const rateInput = container.querySelector("#wiz-stream-rate") as HTMLInputElement;
      const durInput = container.querySelector("#wiz-stream-duration") as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      assert.ok(setter);

      await act(async () => {
        setter.call(rateInput, "0.25");
        rateInput.dispatchEvent(new window.Event("input", { bubbles: true }));
        rateInput.dispatchEvent(new window.Event("change", { bubbles: true }));
        setter.call(durInput, "40");
        durInput.dispatchEvent(new window.Event("input", { bubbles: true }));
        durInput.dispatchEvent(new window.Event("change", { bubbles: true }));
      });

      const totalBox = container.querySelector('[data-testid="stream-total-deposit"]');
      assert.ok(totalBox?.textContent?.includes("10 tokens"));
      assert.ok(totalBox?.textContent?.includes("100000000 base units"));

      const axeRes = await axe.run(container, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
        rules: { "color-contrast": { enabled: false } },
      });
      assert.deepStrictEqual(axeRes.violations, []);
    } finally {
      await act(async () => {
        root.unmount();
      });
      Object.assign(globalThis, prev);
      dom.window.close();
    }
  });
});
