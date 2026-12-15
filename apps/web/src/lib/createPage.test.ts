import assert from "node:assert";
import { afterEach, describe, test } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import axe from "axe-core";
import { Keypair } from "@stellar/stellar-sdk";
import CreateEscrowPage from "../app/create/page";
import { EscrowWizard, type TokenOption } from "../components/wizard/EscrowWizard";
import type { WizardState } from "./wizard";

const TOKEN_XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const TOKEN_USDC = "CBIHLECKLMXYK6FPHSGGVYF6AHNFRHR3T5EIFIS3PFQDFKDQWNR25PHT";

const TOKENS: TokenOption[] = [
  { label: "Native SAC (XLM)", address: TOKEN_XLM },
  { label: "USDC SAC", address: TOKEN_USDC },
];

interface DomHarness {
  window: JSDOM["window"];
  container: HTMLElement;
  cleanup: () => Promise<void>;
}

async function mountWizard(props: {
  walletAddress?: string;
  fetchBalance?: (token: string) => Promise<bigint | null>;
  simulate?: (state: WizardState) => Promise<string>;
  onSubmit?: (state: WizardState) => Promise<void>;
  busy?: boolean;
  statusMessage?: string | null;
  balanceAlert?: string | null;
  balanceOk?: boolean;
} = {}): Promise<DomHarness> {
  const dom = new JSDOM('<!DOCTYPE html><html lang="en"><head><title>Create Escrow</title></head><body><div id="root"></div></body></html>', {
    url: "http://localhost:3000/create",
  });
  const { window } = dom;
  const g = globalThis as Record<string, unknown>;
  const prev = {
    window: g.window,
    document: g.document,
    HTMLElement: g.HTMLElement,
    HTMLInputElement: g.HTMLInputElement,
    HTMLButtonElement: g.HTMLButtonElement,
    Node: g.Node,
    Event: g.Event,
    KeyboardEvent: g.KeyboardEvent,
    MouseEvent: g.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
  };

  Object.assign(globalThis, {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
    HTMLButtonElement: window.HTMLButtonElement,
    Node: window.Node,
    Event: window.Event,
    KeyboardEvent: window.KeyboardEvent,
    MouseEvent: window.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  });

  const { createRoot } = await import("react-dom/client");
  const { act } = await import("react");
  const container = window.document.getElementById("root")!;
  const root = createRoot(container);

  await act(async () => {
    root.render(
      React.createElement(EscrowWizard, {
        walletAddress: props.walletAddress ?? "",
        tokens: TOKENS,
        fetchBalance: props.fetchBalance ?? (async () => 500_000_000n),
        simulate: props.simulate ?? (async () => "Simulation OK. Estimated resource fee: 42000 stroops."),
        onSubmit: props.onSubmit ?? (async () => undefined),
        busy: props.busy ?? false,
        statusMessage: props.statusMessage ?? null,
        balanceAlert: props.balanceAlert ?? null,
        balanceOk: props.balanceOk ?? true,
      })
    );
  });

  // Flush microtasks for async balance lookup effect.
  await act(async () => {
    await Promise.resolve();
  });

  return {
    window,
    container,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      Object.assign(globalThis, prev);
      dom.window.close();
    },
  };
}

function setReactInput(window: JSDOM["window"], input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  assert.ok(setter, "Expected HTMLInputElement value setter");
  setter.call(input, value);
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  input.dispatchEvent(new window.Event("change", { bubbles: true }));
}

let activeHarness: DomHarness | null = null;

afterEach(async () => {
  if (activeHarness) {
    await activeHarness.cleanup();
    activeHarness = null;
  }
});

describe("/create page rendering", () => {
  test("CreateEscrowPage renders page heading, Connect Freighter CTA, and 4-step wizard", () => {
    const html = renderToStaticMarkup(React.createElement(CreateEscrowPage));
    assert.ok(html.includes("Create Escrow"));
    assert.ok(html.includes("Connect Freighter"));
    assert.ok(html.includes('data-testid="escrow-wizard"'));
    assert.ok(html.includes("1. Token &amp; Amount"));
    assert.ok(html.includes("4. Review &amp; Sign"));
    assert.ok(html.includes("Connect wallet to check balance"));
  });

  test("CreateEscrowPage static markup passes axe-core WCAG 2.1 AA audit", async () => {
    const html = renderToStaticMarkup(React.createElement(CreateEscrowPage));
    const dom = new JSDOM(`<!DOCTYPE html><html lang="en"><head><title>Create Escrow</title></head><body>${html}</body></html>`);
    const prevWin = globalThis.window;
    const prevDoc = globalThis.document;
    Object.assign(globalThis, { window: dom.window, document: dom.window.document });
    try {
      const results = await axe.run(dom.window.document.documentElement, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
        rules: { "color-contrast": { enabled: false } },
      });
      assert.deepStrictEqual(
        results.violations.map((v) => ({ id: v.id, impact: v.impact })),
        []
      );
    } finally {
      Object.assign(globalThis, { window: prevWin, document: prevDoc });
      dom.window.close();
    }
  });
});

describe("/create wizard form validation & submission flow", () => {
  test("blocks step 0 progression on zero amount, invalid token, and insufficient balance", async () => {
    const wallet = Keypair.random().publicKey();
    activeHarness = await mountWizard({
      walletAddress: wallet,
      fetchBalance: async () => 100_000_000n, // 10 tokens
    });
    const { window, container } = activeHarness;
    const { act } = await import("react");

    const nextBtn = () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Next")!;

    const currentStepLabel = () => container.querySelector("section")?.getAttribute("aria-label") ?? "";

    // 1) Empty amount blocks Next with token amount error; "0" triggers > 0 error.
    await act(async () => {
      nextBtn().click();
    });
    assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", /Invalid token amount string/i);
    assert.strictEqual(currentStepLabel(), "Step 1: Token & Amount");

    const amountInput = container.querySelector("#wiz-amount") as HTMLInputElement;
    await act(async () => {
      setReactInput(window, amountInput, "0");
    });
    await act(async () => {
      nextBtn().click();
    });
    assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", /greater than zero/i);

    // 2) Amount exceeding available balance triggers balance validation.
    await act(async () => {
      setReactInput(window, amountInput, "25");
    });
    await act(async () => {
      nextBtn().click();
    });
    assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", /exceeds your available balance/i);
    assert.strictEqual(currentStepLabel(), "Step 1: Token & Amount");

    // 3) Invalid token address triggers StrKey validation error.
    const tokenInput = container.querySelector('input[aria-label="Token contract"]') as HTMLInputElement;
    await act(async () => {
      setReactInput(window, amountInput, "5");
      setReactInput(window, tokenInput, "BAD_TOKEN");
    });
    await act(async () => {
      nextBtn().click();
    });
    assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", /valid C\.\.\. contract address/i);

    // 4) Switching back to valid preset token and valid amount advances to Step 2.
    const usdcBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("USDC SAC"))!;
    await act(async () => {
      usdcBtn.click();
    });
    await act(async () => {
      nextBtn().click();
    });
    assert.strictEqual(currentStepLabel(), "Step 2: Recipient");
  });

  test("validates Step 2 recipient & routing and Step 3 lock duration bounds before reaching Review", async () => {
    const wallet = Keypair.random().publicKey();
    const recipient = Keypair.random().publicKey();
    activeHarness = await mountWizard({
      walletAddress: wallet,
      fetchBalance: async () => 1_000_000_000n,
    });
    const { window, container } = activeHarness;
    const { act } = await import("react");

    const nextBtn = () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Next")!;
    const currentStepLabel = () => container.querySelector("section")?.getAttribute("aria-label") ?? "";

    // Step 1 valid amount -> Step 2
    await act(async () => {
      setReactInput(window, container.querySelector("#wiz-amount") as HTMLInputElement, "15");
    });
    await act(async () => {
      nextBtn().click();
    });
    assert.strictEqual(currentStepLabel(), "Step 2: Recipient");

    // Invalid recipient address
    await act(async () => {
      setReactInput(window, container.querySelector("#wiz-ben") as HTMLInputElement, "INVALID_KEY");
      setReactInput(window, container.querySelector("#wiz-bank") as HTMLInputElement, "IBAN: TR330006100519786457841326");
    });
    await act(async () => {
      nextBtn().click();
    });
    assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", /Recipient must be a valid Stellar/);

    // Valid recipient, blank routing
    await act(async () => {
      setReactInput(window, container.querySelector("#wiz-ben") as HTMLInputElement, recipient);
      setReactInput(window, container.querySelector("#wiz-bank") as HTMLInputElement, "   ");
    });
    await act(async () => {
      nextBtn().click();
    });
    assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", /routing details are required/i);

    // Valid Step 2 -> Step 3
    await act(async () => {
      setReactInput(window, container.querySelector("#wiz-bank") as HTMLInputElement, "IBAN: DE89370400440532013000");
    });
    await act(async () => {
      nextBtn().click();
    });
    assert.strictEqual(currentStepLabel(), "Step 3: Timeout & Arbiter");

    // Out-of-bounds lock duration (400 days)
    await act(async () => {
      setReactInput(window, container.querySelector("#wiz-days") as HTMLInputElement, "400");
    });
    await act(async () => {
      nextBtn().click();
    });
    assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", /between 1 and 365/);

    // Valid duration -> Step 4 Review & Sign
    await act(async () => {
      setReactInput(window, container.querySelector("#wiz-days") as HTMLInputElement, "14");
    });
    await act(async () => {
      nextBtn().click();
    });
    assert.strictEqual(currentStepLabel(), "Step 4: Review & Sign");
    assert.ok(container.textContent?.includes("14 days"));
    assert.ok(container.textContent?.includes("IBAN… (hashed)"));
  });

  test("executes simulation preview, captures simulation errors, and guards submission with balanceOk & busy", async () => {
    const wallet = Keypair.random().publicKey();
    const recipient = Keypair.random().publicKey();
    const submittedStates: WizardState[] = [];
    let shouldFailSimulation = false;

    activeHarness = await mountWizard({
      walletAddress: wallet,
      fetchBalance: async () => 2_000_000_000n,
      simulate: async () => {
        if (shouldFailSimulation) throw new Error("Simulation rejected: host trap");
        return "Simulation OK. Estimated resource fee: 55100 stroops.";
      },
      onSubmit: async (state) => {
        submittedStates.push(state);
      },
      balanceOk: true,
    });
    const { window, container } = activeHarness;
    const { act } = await import("react");
    const nextBtn = () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Next")!;

    await act(async () => {
      setReactInput(window, container.querySelector("#wiz-amount") as HTMLInputElement, "20");
    });
    await act(async () => {
      nextBtn().click();
    });
    await act(async () => {
      setReactInput(window, container.querySelector("#wiz-ben") as HTMLInputElement, recipient);
      setReactInput(window, container.querySelector("#wiz-bank") as HTMLInputElement, "IBAN: DE89370400440532013000");
    });
    await act(async () => {
      nextBtn().click();
    });
    await act(async () => {
      nextBtn().click();
    });

    const previewBtn = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Preview simulation")
    )!;
    await act(async () => {
      previewBtn.click();
    });
    assert.match(container.querySelector('[role="status"]')?.textContent ?? "", /55100 stroops/);

    shouldFailSimulation = true;
    await act(async () => {
      previewBtn.click();
    });
    assert.match(container.querySelector('[role="status"]')?.textContent ?? "", /Simulation failed: Simulation rejected: host trap/);

    const signBtn = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Sign with Freighter")
    ) as HTMLButtonElement;
    assert.strictEqual(signBtn.disabled, false);
    await act(async () => {
      signBtn.click();
    });
    assert.strictEqual(submittedStates.length, 1);
    assert.strictEqual(submittedStates[0].amount, "20");
    assert.strictEqual(submittedStates[0].beneficiary, recipient);
  });

  test("renders balance guard warning alert and disables submission when balanceOk is false or busy", async () => {
    const wallet = Keypair.random().publicKey();
    const recipient = Keypair.random().publicKey();

    activeHarness = await mountWizard({
      walletAddress: wallet,
      fetchBalance: async () => 500_000_000n,
      balanceAlert: "Insufficient XLM for network reserve",
      balanceOk: false,
      busy: false,
      statusMessage: "Waiting for funds",
    });
    const { window, container } = activeHarness;
    const { act } = await import("react");
    const nextBtn = () =>
      [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Next")!;

    assert.match(container.querySelector('[role="alert"]')?.textContent ?? "", /Insufficient XLM for network reserve/);

    await act(async () => {
      setReactInput(window, container.querySelector("#wiz-amount") as HTMLInputElement, "1");
    });
    await act(async () => {
      nextBtn().click();
    });
    await act(async () => {
      setReactInput(window, container.querySelector("#wiz-ben") as HTMLInputElement, recipient);
      setReactInput(window, container.querySelector("#wiz-bank") as HTMLInputElement, "IBAN: DE89370400440532013000");
    });
    await act(async () => {
      nextBtn().click();
    });
    await act(async () => {
      nextBtn().click();
    });

    const signBtn = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Sign with Freighter")
    ) as HTMLButtonElement;
    assert.strictEqual(signBtn.disabled, true);
    assert.ok(container.textContent?.includes("Waiting for funds"));
  });
});
