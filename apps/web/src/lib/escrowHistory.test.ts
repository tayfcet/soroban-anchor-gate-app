import assert from "node:assert";
import { describe, test } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import axe from "axe-core";
import { Keypair } from "@stellar/stellar-sdk";
import {
  ESCROW_HISTORY_STORAGE_KEY,
  MAX_ESCROW_HISTORY_ITEMS,
  clearEscrowHistory,
  loadEscrowHistory,
  recordEscrowHistory,
  shortenTxHash,
  type RecentEscrowEntry,
  type StorageLike,
} from "./escrowHistory";
import { RecentEscrowsDrawer } from "../components/RecentEscrowsDrawer";

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v);
    },
    removeItem: (k) => {
      store.delete(k);
    },
  };
}

describe("localStorage escrow history helper", () => {
  test("handles SSR / missing storage and SecurityError safely", () => {
    assert.deepStrictEqual(loadEscrowHistory(null), []);
    assert.deepStrictEqual(clearEscrowHistory(null), []);

    const throwingStorage: StorageLike = {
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
    assert.deepStrictEqual(loadEscrowHistory(throwingStorage), []);
    assert.doesNotThrow(() =>
      recordEscrowHistory(
        {
          id: "101",
          txHash: "abc123",
          walletAddress: Keypair.random().publicKey(),
          action: "created",
          timestamp: "2026-12-15T12:00:00.000Z",
        },
        throwingStorage
      )
    );
  });

  test("ignores malformed JSON, non-array payloads, and incomplete items", () => {
    const storage = createMemoryStorage();
    storage.store.set(ESCROW_HISTORY_STORAGE_KEY, "{broken-json");
    assert.deepStrictEqual(loadEscrowHistory(storage), []);

    storage.store.set(ESCROW_HISTORY_STORAGE_KEY, JSON.stringify({ id: "1" }));
    assert.deepStrictEqual(loadEscrowHistory(storage), []);

    storage.store.set(
      ESCROW_HISTORY_STORAGE_KEY,
      JSON.stringify([
        { id: "bad-action", txHash: "h1", walletAddress: "G1", action: "hacked" },
        { id: "42", txHash: "tx42", walletAddress: "GABC", action: "created", amount: "10", token: "XLM" },
      ])
    );
    const items = loadEscrowHistory(storage);
    assert.strictEqual(items.length, 1);
    assert.strictEqual(items[0].id, "42");
    assert.strictEqual(items[0].token, "XLM");
  });

  test("persists entries, deduplicates by txHash or id+action, and caps at MAX_ESCROW_HISTORY_ITEMS", () => {
    const storage = createMemoryStorage();
    const walletA = Keypair.random().publicKey();
    const walletB = Keypair.random().publicKey();

    recordEscrowHistory(
      {
        id: "1",
        txHash: "hash_one",
        walletAddress: walletA,
        action: "created",
        token: "USDC",
        amount: "250",
        timestamp: "2026-12-15T10:00:00.000Z",
      },
      storage
    );
    // Same id+action for walletA updates/dedups rather than duplicating
    recordEscrowHistory(
      {
        id: "1",
        txHash: "hash_one_v2",
        walletAddress: walletA,
        action: "created",
        token: "USDC",
        amount: "250",
        timestamp: "2026-12-15T10:05:00.000Z",
      },
      storage
    );
    // Different action on same id stays distinct
    recordEscrowHistory(
      {
        id: "1",
        txHash: "hash_release",
        walletAddress: walletA,
        action: "released",
        timestamp: "2026-12-15T10:10:00.000Z",
      },
      storage
    );
    recordEscrowHistory(
      {
        id: "2",
        txHash: "hash_b",
        walletAddress: walletB,
        action: "refunded",
        timestamp: "2026-12-15T10:15:00.000Z",
      },
      storage
    );

    assert.strictEqual(loadEscrowHistory(storage, walletA).length, 2);
    assert.strictEqual(loadEscrowHistory(storage, walletB).length, 1);

    // Fill beyond cap
    for (let i = 10; i < 45; i++) {
      recordEscrowHistory(
        {
          id: String(i),
          txHash: `hash_${i}`,
          walletAddress: walletA,
          action: "created",
          timestamp: "2026-12-15T11:00:00.000Z",
        },
        storage
      );
    }
    const all = loadEscrowHistory(storage);
    assert.strictEqual(all.length, MAX_ESCROW_HISTORY_ITEMS);
    assert.strictEqual(all[0].id, "44");

    // Clear only walletA keeps walletB if present; test isolated wallet clear
    const iso = createMemoryStorage();
    recordEscrowHistory(
      { id: "7", txHash: "tx7", walletAddress: walletA, action: "created", timestamp: "2026-12-15T12:00:00.000Z" },
      iso
    );
    recordEscrowHistory(
      { id: "8", txHash: "tx8", walletAddress: walletB, action: "disputed", timestamp: "2026-12-15T12:01:00.000Z" },
      iso
    );
    clearEscrowHistory(iso, walletA);
    assert.strictEqual(loadEscrowHistory(iso, walletA).length, 0);
    assert.strictEqual(loadEscrowHistory(iso, walletB).length, 1);

    clearEscrowHistory(iso);
    assert.strictEqual(loadEscrowHistory(iso).length, 0);
  });

  test("shortenTxHash truncates long hashes cleanly", () => {
    assert.strictEqual(shortenTxHash("short"), "short");
    assert.strictEqual(
      shortenTxHash("9f2c1b7d4e6a8c0d2f4b6a8c0e2d4f6a8b0c2e4d6f8a0b2c4d6e8f0a2b4c6d8e"),
      "9f2c1b7d…4c6d8e"
    );
  });
});

describe("<RecentEscrowsDrawer /> UI & accessibility", () => {
  test("renders escrow jump links and empty state cleanly via SSR", () => {
    const wallet = Keypair.random().publicKey();
    const entries: RecentEscrowEntry[] = [
      {
        id: "77",
        txHash: "9f2c1b7d4e6a8c0d2f4b6a8c0e2d4f6a8b0c2e4d6f8a0b2c4d6e8f0a2b4c6d8e",
        walletAddress: wallet,
        action: "created",
        token: "USDC",
        amount: "500",
        timestamp: "2026-12-15T12:00:00.000Z",
      },
    ];
    const html = renderToStaticMarkup(React.createElement(RecentEscrowsDrawer, { walletAddress: wallet, entries }));
    assert.ok(html.includes('href="/escrow/77"'));
    assert.ok(html.includes("Escrow #77"));
    assert.ok(html.includes("500 USDC"));
    assert.ok(html.includes("9f2c1b7d…4c6d8e"));

    const emptyHtml = renderToStaticMarkup(React.createElement(RecentEscrowsDrawer, { entries: [] }));
    assert.ok(emptyHtml.includes("No recent escrows recorded"));
  });

  test("supports collapsible toggle, clear history action, and zero axe violations in JSDOM", async () => {
    const storage = createMemoryStorage();
    const wallet = Keypair.random().publicKey();
    recordEscrowHistory(
      {
        id: "99",
        txHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        walletAddress: wallet,
        action: "released",
        token: "XLM",
        amount: "120",
        timestamp: "2026-12-15T12:00:00.000Z",
      },
      storage
    );

    const dom = new JSDOM('<!DOCTYPE html><html lang="en"><head><title>History</title></head><body><main><div id="root"></div></main></body></html>', {
      url: "http://localhost:3000/",
    });
    const { window } = dom;
    const g = globalThis as Record<string, unknown>;
    const prev = {
      window: g.window,
      self: g.self,
      document: g.document,
      HTMLElement: g.HTMLElement,
      Node: g.Node,
      Event: g.Event,
      IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
    };

    Object.assign(globalThis, {
      window,
      self: window,
      document: window.document,
      HTMLElement: window.HTMLElement,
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
        root.render(React.createElement(RecentEscrowsDrawer, { walletAddress: wallet, storage }));
      });

      assert.ok(container.textContent?.includes("Escrow #99"));

      const toggle = container.querySelector('[data-testid="recent-escrows-toggle"]') as HTMLButtonElement;
      assert.strictEqual(toggle.getAttribute("aria-expanded"), "true");

      const axeRes = await axe.run(container, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
        rules: { "color-contrast": { enabled: false } },
      });
      assert.deepStrictEqual(axeRes.violations, []);

      await act(async () => {
        toggle.click();
      });
      assert.strictEqual(toggle.getAttribute("aria-expanded"), "false");
      assert.ok(!container.textContent?.includes("Escrow #99"));

      await act(async () => {
        toggle.click();
      });
      assert.ok(container.textContent?.includes("Escrow #99"));

      const clearBtn = container.querySelector('[data-testid="recent-escrows-clear"]') as HTMLButtonElement;
      await act(async () => {
        clearBtn.click();
      });
      assert.strictEqual(loadEscrowHistory(storage, wallet).length, 0);
      assert.ok(container.textContent?.includes("No escrows recorded"));
    } finally {
      await act(async () => {
        root.unmount();
      });
      Object.assign(globalThis, prev);
      dom.window.close();
    }
  });
});
