import { test, describe } from "node:test";
import assert from "node:assert";
import * as React from "react";
import type { Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { Keypair } from "@stellar/stellar-sdk";
import {
  initialWizardState,
  validateStep,
  wizardReducer,
  LAST_STEP,
  WIZARD_DRAFT_STORAGE_KEY,
  extractSafeWizardDraft,
  saveWizardDraft,
  loadWizardDraft,
  clearWizardDraft,
  type WizardDraft,
  type WizardState,
  type WizardStorageLike,
} from "./wizard";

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
  test("hydrateDraft restores safe fields only and keeps routingInfo empty", () => {
    const base = filled({ routingInfo: "SECRET-IBAN" });
    const draft = {
      token: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      amount: "42.5",
      beneficiary: Keypair.random().publicKey(),
      lockDurationDays: "14",
      routingInfo: "SHOULD-NEVER-HYDRATE",
    } as Partial<WizardDraft> & { routingInfo?: string };
    const hydrated = wizardReducer(base, { type: "hydrateDraft", draft });
    assert.strictEqual(hydrated.token, draft.token);
    assert.strictEqual(hydrated.amount, "42.5");
    assert.strictEqual(hydrated.beneficiary, draft.beneficiary);
    assert.strictEqual(hydrated.lockDurationDays, "14");
    assert.strictEqual(hydrated.routingInfo, "");
  });
  test("clearSensitive clears routingInfo while preserving safe fields", () => {
    const cleared = wizardReducer(filled({ amount: "99", routingInfo: "DE89370400440532013000" }), {
      type: "clearSensitive",
    });
    assert.strictEqual(cleared.routingInfo, "");
    assert.strictEqual(cleared.amount, "99");
  });
});

function createMemoryStorage(): { storage: WizardStorageLike; map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    storage: {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => {
        map.set(k, v);
      },
      removeItem: (k) => {
        map.delete(k);
      },
    },
  };
}

describe("wizard sessionStorage draft persistence", () => {
  test("extractSafeWizardDraft excludes routingInfo/IBAN and persists only safe fields", () => {
    const { storage, map } = createMemoryStorage();
    const state = filled({
      amount: "125.5",
      lockDurationDays: "21",
      routingInfo: "IBAN: DE89370400440532013000",
    });

    const safe = extractSafeWizardDraft(state);
    assert.deepStrictEqual(Object.keys(safe).sort(), ["amount", "beneficiary", "lockDurationDays", "token"]);
    assert.strictEqual("routingInfo" in safe, false);

    assert.strictEqual(saveWizardDraft(state, storage), true);
    const raw = map.get(WIZARD_DRAFT_STORAGE_KEY) ?? "";
    assert.ok(raw.includes("125.5"));
    assert.strictEqual(raw.includes("DE89370400440532013000"), false, "plaintext IBAN must never be persisted");
    assert.strictEqual(raw.includes("routingInfo"), false);

    const restored = loadWizardDraft(storage);
    assert.deepStrictEqual(restored, {
      token: state.token,
      amount: "125.5",
      beneficiary: state.beneficiary,
      lockDurationDays: "21",
    });

    clearWizardDraft(storage);
    assert.strictEqual(loadWizardDraft(storage), null);
  });

  test("loadWizardDraft ignores injected routingInfo/IBAN keys and malformed storage data", () => {
    const { storage, map } = createMemoryStorage();
    map.set(
      WIZARD_DRAFT_STORAGE_KEY,
      JSON.stringify({
        token: TOKEN,
        amount: "50",
        beneficiary: "GABC",
        lockDurationDays: "7",
        routingInfo: "DE89370400440532013000",
        iban: "DE89370400440532013000",
      })
    );
    const loaded = loadWizardDraft(storage);
    assert.deepStrictEqual(loaded, {
      token: TOKEN,
      amount: "50",
      beneficiary: "GABC",
      lockDurationDays: "7",
    });
    assert.strictEqual(Object.hasOwn(loaded ?? {}, "routingInfo"), false);

    map.set(WIZARD_DRAFT_STORAGE_KEY, "{not-valid-json");
    assert.strictEqual(loadWizardDraft(storage), null);

    const throwingStorage: WizardStorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };
    assert.strictEqual(saveWizardDraft(filled(), throwingStorage), false);
    assert.strictEqual(loadWizardDraft(throwingStorage), null);
    assert.doesNotThrow(() => clearWizardDraft(throwingStorage));
  });

  test("EscrowWizard restores safe draft after reload and wipes sensitive IBAN input on unmount", async () => {
    const dom = new JSDOM("<!DOCTYPE html><html><body><div id='root'></div></body></html>", {
      url: "https://localhost/",
    });
    const { window } = dom;
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevHTMLElement = globalThis.HTMLElement;
    const prevElement = globalThis.Element;
    const prevNode = globalThis.Node;
    const prevEvent = globalThis.Event;
    const prevInputEvent = globalThis.InputEvent;
    const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

    Object.assign(globalThis, {
      window,
      document: window.document,
      HTMLElement: window.HTMLElement,
      Element: window.Element,
      Node: window.Node,
      Event: window.Event,
      InputEvent: window.InputEvent,
      IS_REACT_ACT_ENVIRONMENT: true,
    });

    const { createRoot } = await import("react-dom/client");
    const { EscrowWizard } = await import("../components/wizard/EscrowWizard");

    const container = window.document.getElementById("root")!;
    let root: Root | null = createRoot(container);
    const ben = Keypair.random().publicKey();

    const setDomInputValue = async (input: HTMLInputElement, val: string) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      await React.act(async () => {
        setter?.call(input, val);
        input.dispatchEvent(new window.Event("input", { bubbles: true }));
      });
    };

    try {
      const wizardProps = {
        walletAddress: ben,
        tokens: [{ label: "USDC", address: TOKEN }],
        fetchBalance: async () => 1_000_000_000n,
        simulate: async () => "ok",
        onSubmit: async () => undefined,
        busy: false,
        statusMessage: null,
      };

      // 1. Mount wizard, enter amount, advance to step 2, enter beneficiary and sensitive IBAN
      await React.act(async () => {
        root?.render(React.createElement(EscrowWizard, wizardProps));
      });
      await React.act(async () => {
        await Promise.resolve();
      });

      const amountInput = window.document.getElementById("wiz-amount") as HTMLInputElement;
      await setDomInputValue(amountInput, "45");
      assert.strictEqual(amountInput.value, "45");

      const nextBtn = Array.from(window.document.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Next")
      )!;
      await React.act(async () => {
        nextBtn.click();
      });

      const benInput = window.document.getElementById("wiz-ben") as HTMLInputElement;
      const bankInput = window.document.getElementById("wiz-bank") as HTMLInputElement;
      await setDomInputValue(benInput, ben);
      await setDomInputValue(bankInput, "IBAN: DE89370400440532013000");

      const storedRaw = window.sessionStorage.getItem(WIZARD_DRAFT_STORAGE_KEY) ?? "";
      assert.ok(storedRaw.includes("45"));
      assert.ok(storedRaw.includes(ben));
      assert.strictEqual(storedRaw.includes("DE89370400440532013000"), false);

      // 2. Unmount (simulating leaving page / accidental refresh) -> sensitive input element wiped
      await React.act(async () => {
        root?.unmount();
        root = null;
      });
      assert.strictEqual(bankInput.value, "");

      // 3. Re-mount -> amount and beneficiary restore from sessionStorage, IBAN remains blank
      root = createRoot(container);
      await React.act(async () => {
        root?.render(React.createElement(EscrowWizard, wizardProps));
      });
      await React.act(async () => {
        await Promise.resolve();
      });

      const restoredAmount = window.document.getElementById("wiz-amount") as HTMLInputElement;
      assert.strictEqual(restoredAmount.value, "45");

      const nextBtn2 = Array.from(window.document.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Next")
      )!;
      await React.act(async () => {
        nextBtn2.click();
      });

      const restoredBen = window.document.getElementById("wiz-ben") as HTMLInputElement;
      const restoredBank = window.document.getElementById("wiz-bank") as HTMLInputElement;
      assert.strictEqual(restoredBen.value, ben);
      assert.strictEqual(restoredBank.value, "");
    } finally {
      if (root) {
        const current = root;
        root = null;
        await React.act(async () => {
          current.unmount();
        });
      }
      Object.assign(globalThis, {
        window: prevWindow,
        document: prevDocument,
        HTMLElement: prevHTMLElement,
        Element: prevElement,
        Node: prevNode,
        Event: prevEvent,
        InputEvent: prevInputEvent,
        IS_REACT_ACT_ENVIRONMENT: prevActEnv,
      });
      dom.window.close();
    }
  });
});
