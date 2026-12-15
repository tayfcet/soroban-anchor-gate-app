import assert from "node:assert";
import { describe, test } from "node:test";
import {
  DEFAULT_FUTURENET_PASSPHRASE,
  DEFAULT_FUTURENET_RPC_URL,
  DEFAULT_MAINNET_PASSPHRASE,
  DEFAULT_MAINNET_RPC_URL,
  DEFAULT_TESTNET_CONTRACT_ID,
  DEFAULT_TESTNET_PASSPHRASE,
  DEFAULT_TESTNET_RPC_URL,
  NETWORK_PREF_STORAGE_KEY,
  detectNetworkLabel,
  measureRpcHealthLatency,
  readSavedNetworkPreference,
  saveNetworkPreference,
  validateContractId,
  validateNetworkPassphrase,
  validateRpcUrl,
  getAppConfig,
} from "./config";

describe("Application Configuration Validation", () => {
  test("validateContractId accepts valid C... StrKey contract address", () => {
    const valid = validateContractId(DEFAULT_TESTNET_CONTRACT_ID);
    assert.strictEqual(valid, DEFAULT_TESTNET_CONTRACT_ID);
  });

  test("validateContractId throws on empty, missing, or invalid contract ID", () => {
    assert.throws(() => validateContractId(""), /Contract ID is required/);
    assert.throws(() => validateContractId(undefined), /Contract ID is required/);
    assert.throws(
      () => validateContractId("INVALID_CONTRACT_ID"),
      /Invalid contract ID format/
    );
  });

  test("validateNetworkPassphrase enforces non-empty passphrase", () => {
    const valid = validateNetworkPassphrase("Test SDF Network ; September 2015");
    assert.strictEqual(valid, "Test SDF Network ; September 2015");
    assert.throws(
      () => validateNetworkPassphrase(""),
      /Stellar network passphrase is required/
    );
  });

  test("validateRpcUrl requires valid http/https prefix", () => {
    const valid = validateRpcUrl("https://soroban-testnet.stellar.org");
    assert.strictEqual(valid, "https://soroban-testnet.stellar.org");
    assert.throws(() => validateRpcUrl("invalid-url"), /Invalid Soroban RPC URL/);
  });

  test("getAppConfig returns configured parameters with default fallbacks", () => {
    const config = getAppConfig();
    assert.strictEqual(config.contractId, DEFAULT_TESTNET_CONTRACT_ID);
    assert.strictEqual(config.rpcUrl, "https://soroban-testnet.stellar.org");
    assert.strictEqual(
      config.networkPassphrase,
      "Test SDF Network ; September 2015"
    );
  });

  test("getAppConfig throws in production when contract ID is unset", () => {
    const origEnv = process.env.NODE_ENV;
    const origContract = process.env.NEXT_PUBLIC_ESCROW_CONTRACT_ID;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      delete process.env.NEXT_PUBLIC_ESCROW_CONTRACT_ID;
      assert.throws(
        () => getAppConfig(),
        /NEXT_PUBLIC_ESCROW_CONTRACT_ID is required in production environment/
      );
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = origEnv;
      if (origContract !== undefined) {
        process.env.NEXT_PUBLIC_ESCROW_CONTRACT_ID = origContract;
      }
    }
  });
});

describe("Network Selector & RPC Health Helpers", () => {
  test("detectNetworkLabel identifies Testnet, Futurenet, Mainnet, and Custom endpoints", () => {
    assert.strictEqual(
      detectNetworkLabel(DEFAULT_TESTNET_PASSPHRASE, DEFAULT_TESTNET_RPC_URL),
      "Testnet"
    );
    assert.strictEqual(
      detectNetworkLabel(DEFAULT_FUTURENET_PASSPHRASE, DEFAULT_FUTURENET_RPC_URL),
      "Futurenet"
    );
    assert.strictEqual(
      detectNetworkLabel(DEFAULT_MAINNET_PASSPHRASE, DEFAULT_MAINNET_RPC_URL),
      "Mainnet"
    );
    assert.strictEqual(
      detectNetworkLabel(DEFAULT_TESTNET_PASSPHRASE, "https://custom-rpc.example.com"),
      "Custom"
    );
    assert.strictEqual(detectNetworkLabel("Private Sandbox Network"), "Custom");
  });

  test("readSavedNetworkPreference & saveNetworkPreference handle SSR, malformed JSON, and round-trips", () => {
    assert.strictEqual(readSavedNetworkPreference(null), null);

    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };

    store.set(NETWORK_PREF_STORAGE_KEY, "{not-valid-json");
    assert.strictEqual(readSavedNetworkPreference(mockStorage), null);

    store.set(
      NETWORK_PREF_STORAGE_KEY,
      JSON.stringify({ preset: "custom", rpcUrl: "bad-url", networkPassphrase: "x" })
    );
    assert.strictEqual(readSavedNetworkPreference(mockStorage), null);

    saveNetworkPreference(
      {
        preset: "futurenet",
        rpcUrl: DEFAULT_FUTURENET_RPC_URL,
        networkPassphrase: DEFAULT_FUTURENET_PASSPHRASE,
      },
      mockStorage
    );
    const loaded = readSavedNetworkPreference(mockStorage);
    assert.deepStrictEqual(loaded, {
      preset: "futurenet",
      rpcUrl: DEFAULT_FUTURENET_RPC_URL,
      networkPassphrase: DEFAULT_FUTURENET_PASSPHRASE,
    });
  });

  test("measureRpcHealthLatency returns healthy round-trip latency and handles HTTP/RPC/timeout failures", async () => {
    const okFetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      assert.strictEqual(body.method, "getHealth");
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { status: "healthy", latestLedger: 9012 } }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }) as typeof fetch;

    const okRes = await measureRpcHealthLatency(DEFAULT_TESTNET_RPC_URL, okFetch);
    assert.strictEqual(okRes.ok, true);
    assert.strictEqual(okRes.status, "healthy");
    assert.strictEqual(okRes.latestLedger, 9012);
    assert.ok(typeof okRes.latencyMs === "number" && okRes.latencyMs >= 0);

    const httpErrFetch = (async () => new Response("bad gateway", { status: 502 })) as typeof fetch;
    const httpRes = await measureRpcHealthLatency(DEFAULT_TESTNET_RPC_URL, httpErrFetch);
    assert.strictEqual(httpRes.ok, false);
    assert.strictEqual(httpRes.status, "http-502");

    const rpcErrFetch = (async () =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { message: "Method missing" } }), {
        status: 200,
      })) as typeof fetch;
    const rpcErr = await measureRpcHealthLatency(DEFAULT_TESTNET_RPC_URL, rpcErrFetch);
    assert.strictEqual(rpcErr.ok, false);
    assert.strictEqual(rpcErr.status, "rpc-error");

    const timeoutFetch = (async () => {
      const e = new Error("aborted");
      e.name = "AbortError";
      throw e;
    }) as typeof fetch;
    const timeoutRes = await measureRpcHealthLatency(DEFAULT_TESTNET_RPC_URL, timeoutFetch, 25);
    assert.strictEqual(timeoutRes.ok, false);
    assert.strictEqual(timeoutRes.status, "timeout");

    const invalidRes = await measureRpcHealthLatency("ftp://nope", okFetch);
    assert.strictEqual(invalidRes.ok, false);
    assert.strictEqual(invalidRes.status, "invalid-url");
  });
});
