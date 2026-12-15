import assert from "node:assert";
import { test, describe } from "node:test";
import { pollTransactionStatus } from "./polling";

const txHash = "a".repeat(64);

function sequenceServer(statuses: Array<{ status: string; ledger?: number }>) {
  let index = 0;
  return {
    getTransaction: async () => statuses[Math.min(index++, statuses.length - 1)],
  } as never;
}

function fakeClock() {
  let time = 0;
  return {
    now: () => time,
    sleep: async (ms: number) => {
      time += ms;
    },
    elapsed: () => time,
  };
}

describe("pollTransactionStatus", () => {
  test("backs off exponentially until SUCCESS", async () => {
    const clock = fakeClock();
    const delays: number[] = [];
    const receipt = await pollTransactionStatus(txHash, {
      server: sequenceServer([
        { status: "PENDING" },
        { status: "NOT_FOUND" },
        { status: "SUCCESS", ledger: 42 },
      ]),
      now: clock.now,
      sleep: async (ms) => {
        delays.push(ms);
        await clock.sleep(ms);
      },
    });

    assert.strictEqual(receipt.status, "SUCCESS");
    assert.strictEqual(receipt.ledger, 42);
    assert.strictEqual(receipt.attempts, 3);
    assert.strictEqual(receipt.elapsedMs, 1_500);
    assert.deepStrictEqual(delays, [500, 1_000]);
  });

  test("caps the delay at maxDelayMs", async () => {
    const clock = fakeClock();
    const delays: number[] = [];
    await pollTransactionStatus(txHash, {
      server: sequenceServer([
        { status: "PENDING" },
        { status: "PENDING" },
        { status: "PENDING" },
        { status: "SUCCESS", ledger: 7 },
      ]),
      initialDelayMs: 500,
      maxDelayMs: 800,
      now: clock.now,
      sleep: async (ms) => {
        delays.push(ms);
        await clock.sleep(ms);
      },
    });
    assert.deepStrictEqual(delays, [500, 800, 800]);
  });

  test("throws immediately when the transaction FAILED", async () => {
    const clock = fakeClock();
    await assert.rejects(
      pollTransactionStatus(txHash, {
        server: sequenceServer([{ status: "FAILED", ledger: 42 }]),
        now: clock.now,
        sleep: clock.sleep,
      }),
      /failed in ledger 42/
    );
  });

  test("times out with diagnostics while still pending", async () => {
    const clock = fakeClock();
    await assert.rejects(
      pollTransactionStatus(txHash, {
        server: sequenceServer([{ status: "NOT_FOUND" }]),
        timeoutMs: 2_000,
        now: clock.now,
        sleep: clock.sleep,
      }),
      /Timed out after 2000ms.*attempts=3.*lastStatus=PENDING/
    );
  });

  test("rejects invalid hashes and options", async () => {
    await assert.rejects(
      pollTransactionStatus("not-a-hash", { server: sequenceServer([]) }),
      /64 hexadecimal characters/
    );
    await assert.rejects(
      pollTransactionStatus(txHash, { server: sequenceServer([]), timeoutMs: 0 }),
      /timeoutMs/
    );
    await assert.rejects(pollTransactionStatus(txHash), /config or server/);
  });

  test("rejects immediately when signal is already aborted without polling", async () => {
    const controller = new AbortController();
    controller.abort();

    let calls = 0;
    const server = {
      getTransaction: async () => {
        calls += 1;
        return { status: "PENDING" };
      },
    } as never;

    await assert.rejects(
      pollTransactionStatus(txHash, {
        server,
        signal: controller.signal,
      }),
      (error: unknown) => error instanceof Error && error.name === "AbortError"
    );
    assert.strictEqual(calls, 0);
  });

  test("rejects immediately when aborted during an in-flight getTransaction call", async () => {
    const controller = new AbortController();
    let activeListeners = 0;
    const origAdd = controller.signal.addEventListener.bind(controller.signal);
    const origRemove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.addEventListener = ((...args: Parameters<AbortSignal["addEventListener"]>) => {
      activeListeners += 1;
      return origAdd(...args);
    }) as AbortSignal["addEventListener"];
    controller.signal.removeEventListener = ((...args: Parameters<AbortSignal["removeEventListener"]>) => {
      activeListeners -= 1;
      return origRemove(...args);
    }) as AbortSignal["removeEventListener"];

    const server = {
      getTransaction: () =>
        new Promise(() => {
          queueMicrotask(() => controller.abort());
        }),
    } as never;

    const startedAt = Date.now();
    await assert.rejects(
      pollTransactionStatus(txHash, {
        server,
        timeoutMs: 60_000,
        signal: controller.signal,
      }),
      (error: unknown) => error instanceof Error && error.name === "AbortError"
    );
    assert.ok(Date.now() - startedAt < 1_000);
    assert.strictEqual(activeListeners, 0);
  });

  test("clears polling setTimeout handle and abort listener when aborted mid-backoff sleep", async () => {
    const controller = new AbortController();
    let activeListeners = 0;
    const origAdd = controller.signal.addEventListener.bind(controller.signal);
    const origRemove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.addEventListener = ((...args: Parameters<AbortSignal["addEventListener"]>) => {
      activeListeners += 1;
      return origAdd(...args);
    }) as AbortSignal["addEventListener"];
    controller.signal.removeEventListener = ((...args: Parameters<AbortSignal["removeEventListener"]>) => {
      activeListeners -= 1;
      return origRemove(...args);
    }) as AbortSignal["removeEventListener"];

    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const pollingTimers = new Set<ReturnType<typeof setTimeout>>();

    globalThis.setTimeout = ((
      fn: (...args: unknown[]) => void,
      ms?: number,
      ...args: unknown[]
    ) => {
      const handle = origSetTimeout(fn, ms, ...args);
      if (typeof ms === "number" && ms >= 30_000) {
        pollingTimers.add(handle);
      }
      return handle;
    }) as typeof setTimeout;

    globalThis.clearTimeout = ((handle?: ReturnType<typeof setTimeout>) => {
      if (handle !== undefined) {
        pollingTimers.delete(handle);
      }
      return origClearTimeout(handle);
    }) as typeof clearTimeout;

    let attempts = 0;
    const server = {
      getTransaction: async () => {
        attempts += 1;
        return { status: "PENDING" };
      },
    } as never;

    const startedAt = Date.now();
    try {
      const promise = pollTransactionStatus(txHash, {
        server,
        initialDelayMs: 60_000,
        maxDelayMs: 60_000,
        timeoutMs: 120_000,
        signal: controller.signal,
      });

      await new Promise((resolve) => origSetTimeout(resolve, 15));
      assert.strictEqual(attempts, 1);
      assert.strictEqual(pollingTimers.size, 1);

      controller.abort();

      await assert.rejects(
        promise,
        (error: unknown) => error instanceof Error && error.name === "AbortError"
      );
      assert.ok(Date.now() - startedAt < 1_000);
      assert.strictEqual(pollingTimers.size, 0);
      assert.strictEqual(activeListeners, 0);
    } finally {
      for (const handle of pollingTimers) {
        origClearTimeout(handle);
      }
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
    }
  });

  test("removes abort listener on normal completion and preserves custom abort reasons", async () => {
    const controller = new AbortController();
    let activeListeners = 0;
    const origAdd = controller.signal.addEventListener.bind(controller.signal);
    const origRemove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.addEventListener = ((...args: Parameters<AbortSignal["addEventListener"]>) => {
      activeListeners += 1;
      return origAdd(...args);
    }) as AbortSignal["addEventListener"];
    controller.signal.removeEventListener = ((...args: Parameters<AbortSignal["removeEventListener"]>) => {
      activeListeners -= 1;
      return origRemove(...args);
    }) as AbortSignal["removeEventListener"];

    const receipt = await pollTransactionStatus(txHash, {
      server: sequenceServer([
        { status: "PENDING" },
        { status: "PENDING" },
        { status: "SUCCESS", ledger: 88 },
      ]),
      initialDelayMs: 1,
      maxDelayMs: 2,
      timeoutMs: 5_000,
      signal: controller.signal,
    });
    assert.strictEqual(receipt.status, "SUCCESS");
    assert.strictEqual(receipt.attempts, 3);
    assert.strictEqual(activeListeners, 0);

    const stringController = new AbortController();
    stringController.abort("user cancelled");
    await assert.rejects(
      pollTransactionStatus(txHash, {
        server: sequenceServer([{ status: "PENDING" }]),
        signal: stringController.signal,
      }),
      (error: unknown) =>
        error instanceof Error &&
        error.name === "AbortError" &&
        error.message === "user cancelled"
    );
  });
});
