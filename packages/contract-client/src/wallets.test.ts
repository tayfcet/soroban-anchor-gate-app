import assert from "node:assert";
import { describe, test } from "node:test";
import {
  Keypair,
  Networks,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
} from "@stellar/stellar-sdk";
import { buildUnsignedXDR } from "./batch";
import {
  AlbedoAdapter,
  FreighterAdapter,
  MockWalletAdapter,
  WalletError,
  XBullAdapter,
  isWalletError,
} from "./wallets";
import { readErrorMessage } from "./wallets/types";
import type {
  AlbedoProvider,
  FreighterApi,
  WalletErrorCode,
  WalletSignOptions,
  XBullSdk,
} from "./wallets";

const contractId =
  "CBIHLECKLMXYK6FPHSGGVYF6AHNFRHR3T5EIFIS3PFQDFKDQWNR25PHT";
const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";

function unsignedXDR(sourceAccount: string): string {
  return buildUnsignedXDR({
    sourceAccount,
    sequence: "4294967296",
    contractId,
    method: "get_escrow",
    args: [nativeToScVal(1n, { type: "u64" })],
    networkPassphrase: TESTNET_PASSPHRASE,
  });
}

function signOptions(overrides: Partial<WalletSignOptions> = {}): WalletSignOptions {
  return { networkPassphrase: TESTNET_PASSPHRASE, ...overrides };
}

async function capture(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  throw new Error("Expected the operation to reject, but it resolved.");
}

async function expectWalletError(
  fn: () => Promise<unknown>,
  code: WalletErrorCode
): Promise<WalletError> {
  const error = await capture(fn);
  if (!(error instanceof WalletError)) {
    throw new Error(`expected a WalletError, got ${String(error)}`);
  }
  assert.equal(error.code, code);
  return error;
}

describe("WalletError", () => {
  test("carries a category, wallet id, and cause", () => {
    const cause = new Error("extension crashed");
    const error = new WalletError("sign_failed", "freighter", "boom", cause);
    assert.equal(error.name, "WalletError");
    assert.equal(error.code, "sign_failed");
    assert.equal(error.wallet, "freighter");
    assert.equal(error.cause, cause);
    assert.equal(readErrorMessage(error), "boom");
  });
});

describe("MockWalletAdapter", () => {
  test("connects and exposes a deterministic address", async () => {
    const keypair = Keypair.random();
    const wallet = new MockWalletAdapter({ keypair });

    assert.equal(await wallet.isAvailable(), true);
    const connection = await wallet.connect();
    assert.equal(connection.address, keypair.publicKey());
    assert.equal(await wallet.getAddress(), keypair.publicKey());
    assert.equal(wallet.address, keypair.publicKey());
  });

  test("requires connect before reading the address or signing", async () => {
    const wallet = new MockWalletAdapter();
    await expectWalletError(() => wallet.getAddress(), "not_connected");
    await expectWalletError(
      () => wallet.signTransaction(unsignedXDR(wallet.address), signOptions()),
      "not_connected"
    );
  });

  test("signs a real envelope that verifies against its keypair", async () => {
    const keypair = Keypair.random();
    const wallet = new MockWalletAdapter({ keypair });
    await wallet.connect();

    const unsigned = unsignedXDR(keypair.publicKey());
    const signed = await wallet.signTransaction(unsigned, signOptions());

    assert.notEqual(signed, unsigned);
    const transaction = TransactionBuilder.fromXDR(
      signed,
      TESTNET_PASSPHRASE
    );
    assert.equal(transaction.signatures.length, 1);

    const signature = transaction.signatures[0].signature;
    assert.equal(
      keypair.verify(transaction.hash(), signature),
      true,
      "the mock wallet must produce a valid Stellar signature"
    );
  });

  test("supports the network passphrase configured on the adapter", async () => {
    const wallet = new MockWalletAdapter({
      networkPassphrase: TESTNET_PASSPHRASE,
    });
    await wallet.connect();
    const signed = await wallet.signTransaction(
      unsignedXDR(wallet.address),
      { networkPassphrase: TESTNET_PASSPHRASE }
    );
    assert.ok(signed.length > 0);
  });

  test("simulates a rejection", async () => {
    const wallet = new MockWalletAdapter({ rejectSigning: true });
    await wallet.connect();
    const error = await expectWalletError(
      () =>
        wallet.signTransaction(unsignedXDR(wallet.address), signOptions()),
      "rejected"
    );
    assert.match(error.message, /rejected/i);
  });

  test("rejects signing for an address it does not control", async () => {
    const wallet = new MockWalletAdapter();
    await wallet.connect();
    await expectWalletError(
      () =>
        wallet.signTransaction(unsignedXDR(wallet.address), signOptions({
          address: Keypair.random().publicKey(),
        })),
      "network_mismatch"
    );
  });

  test("rejects malformed envelopes", async () => {
    const wallet = new MockWalletAdapter();
    await wallet.connect();
    await expectWalletError(
      () => wallet.signTransaction("not-an-envelope", signOptions()),
      "invalid_request"
    );
    await expectWalletError(
      () => wallet.signTransaction("", signOptions()),
      "invalid_request"
    );
  });

  test("requires a network passphrase", async () => {
    const wallet = new MockWalletAdapter();
    await wallet.connect();
    await expectWalletError(
      () =>
        wallet.signTransaction(unsignedXDR(wallet.address), {
          networkPassphrase: " ",
        }),
      "invalid_request"
    );
  });

  test("can simulate an unavailable wallet", async () => {
    const wallet = new MockWalletAdapter({ unavailable: true });
    assert.equal(await wallet.isAvailable(), false);
    await expectWalletError(() => wallet.connect(), "not_installed");
  });

  test("disconnect revokes access", async () => {
    const wallet = new MockWalletAdapter();
    await wallet.connect();
    await wallet.disconnect?.();
    await expectWalletError(() => wallet.getAddress(), "not_connected");
  });
});

function freighterApi(overrides: Partial<FreighterApi> = {}): FreighterApi {
  const address = Keypair.random().publicKey();
  return {
    isConnected: async () => true,
    requestAccess: async () => ({ address }),
    getAddress: async () => ({ address }),
    getNetwork: async () => ({
      network: "TESTNET",
      networkPassphrase: TESTNET_PASSPHRASE,
    }),
    signTransaction: async (xdr: string) => ({ signedTxXdr: xdr }),
    ...overrides,
  };
}

describe("FreighterAdapter", () => {
  test("connects, reads the network, and signs", async () => {
    const api = freighterApi();
    const wallet = new FreighterAdapter({ api });

    assert.equal(wallet.id, "freighter");
    assert.equal(await wallet.isAvailable(), true);

    const connection = await wallet.connect();
    assert.equal(connection.network, "TESTNET");
    assert.equal(connection.networkPassphrase, TESTNET_PASSPHRASE);

    const unsigned = unsignedXDR(connection.address);
    const signed = await wallet.signTransaction(unsigned, signOptions());
    assert.equal(signed, unsigned);
    assert.equal(await wallet.getAddress(), connection.address);
  });

  test("supports Freighter v1 string responses", async () => {
    const address = Keypair.random().publicKey();
    const api: FreighterApi = {
      isConnected: () => true,
      requestAccess: async () => address,
      getAddress: async () => address,
      getNetwork: async () => "PUBLIC",
      signTransaction: (xdr: string) => xdr,
    };
    const wallet = new FreighterAdapter({ api });
    const connection = await wallet.connect();
    assert.equal(connection.address, address);
    assert.equal(connection.network, "PUBLIC");
  });

  test("maps a declined access request to rejected", async () => {
    const api = freighterApi({
      requestAccess: async () => ({ error: "User rejected the request" }),
    });
    const wallet = new FreighterAdapter({ api });
    await expectWalletError(() => wallet.connect(), "rejected");
  });

  test("maps a declined signature to rejected", async () => {
    const api = freighterApi({
      signTransaction: async () => ({ error: "User denied signing" }),
    });
    const wallet = new FreighterAdapter({ api });
    const { address } = await wallet.connect();
    await expectWalletError(
      () => wallet.signTransaction(unsignedXDR(address), signOptions()),
      "rejected"
    );
  });

  test("rejects signing responses without an envelope", async () => {
    const api = freighterApi({ signTransaction: async () => ({}) });
    const wallet = new FreighterAdapter({ api });
    const { address } = await wallet.connect();
    await expectWalletError(
      () => wallet.signTransaction(unsignedXDR(address), signOptions()),
      "malformed_response"
    );
  });

  test("reports not_connected when the extension has no account", async () => {
    const api = freighterApi({
      requestAccess: async () => true,
      getAddress: async () => ({ error: "Freighter is locked" }),
    });
    const wallet = new FreighterAdapter({ api });
    await expectWalletError(() => wallet.connect(), "not_connected");
  });

  test("reports not_installed when no API is available", async () => {
    const wallet = new FreighterAdapter();
    assert.equal(await wallet.isAvailable(), false);
    await expectWalletError(() => wallet.connect(), "not_installed");
  });

  test("validates signing input before contacting the wallet", async () => {
    const wallet = new FreighterAdapter({ api: freighterApi() });
    await wallet.connect();
    await expectWalletError(
      () => wallet.signTransaction("", signOptions()),
      "invalid_request"
    );
  });
});

describe("XBullAdapter", () => {
  function xbullSdk(overrides: Partial<XBullSdk> = {}): XBullSdk {
    const publicKey = Keypair.random().publicKey();
    return {
      connect: async () => ({ publicKey }),
      getPublicKey: async () => publicKey,
      signXDR: async (xdr: string) => ({ signedXDR: xdr }),
      ...overrides,
    };
  }

  test("connects and signs through signXDR", async () => {
    const wallet = new XBullAdapter({ sdk: xbullSdk() });
    assert.equal(wallet.id, "xbull");
    assert.equal(await wallet.isAvailable(), true);
    const { address } = await wallet.connect();
    const signed = await wallet.signTransaction(
      unsignedXDR(address),
      signOptions()
    );
    assert.ok(signed.length > 0);
  });

  test("falls back to the legacy sign method", async () => {
    const publicKey = Keypair.random().publicKey();
    const wallet = new XBullAdapter({
      sdk: {
        getPublicKey: async () => publicKey,
        sign: async (xdr: string) => xdr,
      },
    });
    await wallet.connect();
    const signed = await wallet.signTransaction(
      unsignedXDR(publicKey),
      signOptions()
    );
    assert.equal(signed.length > 0, true);
  });

  test("maps rejections and malformed responses", async () => {
    const rejected = new XBullAdapter({
      sdk: xbullSdk({
        signXDR: async () => ({ error: "Request cancelled by user" }),
      }),
    });
    const { address } = await rejected.connect();
    await expectWalletError(
      () => rejected.signTransaction(unsignedXDR(address), signOptions()),
      "rejected"
    );

    const malformed = new XBullAdapter({ sdk: xbullSdk({ signXDR: async () => ({}) }) });
    const connected = await malformed.connect();
    await expectWalletError(
      () => malformed.signTransaction(unsignedXDR(connected.address), signOptions()),
      "malformed_response"
    );
  });

  test("reports not_installed without a global SDK", async () => {
    const wallet = new XBullAdapter();
    assert.equal(await wallet.isAvailable(), false);
    await expectWalletError(() => wallet.connect(), "not_installed");
  });
});

describe("AlbedoAdapter", () => {
  function albedoProvider(overrides: Partial<AlbedoProvider> = {}): AlbedoProvider {
    const pubkey = Keypair.random().publicKey();
    return {
      publicKey: async () => ({ pubkey }),
      tx: async (params) => ({ signed_envelope_xdr: params.xdr }),
      ...overrides,
    };
  }

  test("connects and signs with the derived network", async () => {
    let seenNetwork: string | undefined;
    const publicKey = Keypair.random().publicKey();
    const wallet = new AlbedoAdapter({
      provider: {
        publicKey: async () => ({ pubkey: publicKey }),
        tx: async (params) => {
          seenNetwork = params.network;
          return { signed_envelope_xdr: params.xdr };
        },
      },
    });
    assert.equal(wallet.id, "albedo");
    assert.equal(await wallet.isAvailable(), true);

    const { address } = await wallet.connect();
    assert.equal(address, publicKey);
    const signed = await wallet.signTransaction(
      unsignedXDR(address),
      signOptions()
    );
    assert.equal(seenNetwork, "testnet");
    assert.ok(signed.length > 0);
  });

  test("maps mainnet passphrases to Albedo's public network", async () => {
    let seenNetwork: string | undefined;
    const wallet = new AlbedoAdapter({
      provider: albedoProvider({
        tx: async (params) => {
          seenNetwork = params.network;
          return { signed_envelope_xdr: params.xdr };
        },
      }),
    });
    const { address } = await wallet.connect();
    await wallet.signTransaction(unsignedXDR(address), {
      networkPassphrase: "Public Global Stellar Network ; September 2015",
    });
    assert.equal(seenNetwork, "public");
  });

  test("accepts a plain signed envelope string", async () => {
    const wallet = new AlbedoAdapter({
      provider: albedoProvider({ tx: async (params) => params.xdr }),
    });
    const { address } = await wallet.connect();
    const signed = await wallet.signTransaction(
      unsignedXDR(address),
      signOptions()
    );
    assert.ok(signed.length > 0);
  });

  test("rejects malformed public key responses", async () => {
    const wallet = new AlbedoAdapter({
      provider: albedoProvider({ publicKey: async () => ({}) }),
    });
    await expectWalletError(() => wallet.connect(), "malformed_response");
  });

  test("maps a declined signing request to rejected", async () => {
    const wallet = new AlbedoAdapter({
      provider: albedoProvider({
        tx: async () => ({ error: "User denied the request" }),
      }),
    });
    const { address } = await wallet.connect();
    await expectWalletError(
      () => wallet.signTransaction(unsignedXDR(address), signOptions()),
      "rejected"
    );
  });

  test("reports not_installed without a global provider", async () => {
    const wallet = new AlbedoAdapter();
    assert.equal(await wallet.isAvailable(), false);
    await expectWalletError(() => wallet.connect(), "not_installed");
  });
});

async function withGlobalProperty(
  name: string,
  descriptor: PropertyDescriptor,
  fn: () => Promise<void>
): Promise<void> {
  const scope = globalThis as unknown as Record<string, unknown>;
  const previous = Object.getOwnPropertyDescriptor(scope, name);
  Object.defineProperty(scope, name, { ...descriptor, configurable: true });
  try {
    await fn();
  } finally {
    if (previous) {
      Object.defineProperty(scope, name, previous);
    } else {
      delete scope[name];
    }
  }
}

describe("Wallet Adapter Fallback, Capability & Error Normalization", () => {
  test("isWalletError narrows WalletError and rejects unrelated errors and primitives", () => {
    const walletErr = new WalletError("rejected", "freighter", "declined");
    assert.equal(isWalletError(walletErr), true);
    assert.equal(isWalletError(new Error("generic")), false);
    assert.equal(isWalletError({ code: "rejected", wallet: "freighter" }), false);
    assert.equal(isWalletError("rejected"), false);
    assert.equal(isWalletError(null), false);
    assert.equal(isWalletError(undefined), false);
  });

  test("capability checks handle global detection, malformed globals, and throwing getters", async () => {
    const freighterAddr = Keypair.random().publicKey();
    await withGlobalProperty(
      "freighterApi",
      {
        value: {
          getAddress: async () => ({ address: freighterAddr }),
          signTransaction: async (xdr: string) => ({ signedTxXdr: xdr }),
        },
        writable: true,
      },
      async () => {
        const wallet = new FreighterAdapter();
        assert.equal(await wallet.isAvailable(), true);
        const conn = await wallet.connect();
        assert.equal(conn.address, freighterAddr);
      }
    );

    // Non-conforming global without required methods resolves false
    await withGlobalProperty(
      "freighterApi",
      { value: { isConnected: () => true }, writable: true },
      async () => {
        const wallet = new FreighterAdapter();
        assert.equal(await wallet.isAvailable(), false);
        const err = await expectWalletError(() => wallet.connect(), "not_installed");
        assert.equal(isWalletError(err), true);
      }
    );

    // Throwing global getter resolves false on isAvailable() and throws on connect()
    await withGlobalProperty(
      "freighterApi",
      {
        get() {
          throw new Error("extension sandbox failure");
        },
      },
      async () => {
        const wallet = new FreighterAdapter();
        assert.equal(await wallet.isAvailable(), false);
      }
    );

    // XBull global detection + throwing global getter
    const xbullPk = Keypair.random().publicKey();
    await withGlobalProperty(
      "xBullSDK",
      {
        value: {
          getPublicKey: async () => xbullPk,
          signXDR: async (xdr: string) => ({ signedXDR: xdr }),
        },
        writable: true,
      },
      async () => {
        const wallet = new XBullAdapter();
        assert.equal(await wallet.isAvailable(), true);
        assert.equal((await wallet.connect()).address, xbullPk);
      }
    );
    await withGlobalProperty(
      "xBullSDK",
      {
        get() {
          throw "xBull global getter threw";
        },
      },
      async () => {
        const wallet = new XBullAdapter();
        assert.equal(await wallet.isAvailable(), false);
      }
    );

    // Albedo global detection + malformed global
    const albedoPk = Keypair.random().publicKey();
    await withGlobalProperty(
      "albedo",
      {
        value: {
          publicKey: async () => ({ pubkey: albedoPk }),
          tx: async (params: { xdr: string }) => ({
            signed_envelope_xdr: params.xdr,
          }),
        },
        writable: true,
      },
      async () => {
        const wallet = new AlbedoAdapter();
        assert.equal(await wallet.isAvailable(), true);
        assert.equal((await wallet.connect()).address, albedoPk);
      }
    );
    await withGlobalProperty(
      "albedo",
      {
        get() {
          throw 500;
        },
      },
      async () => {
        const wallet = new AlbedoAdapter();
        assert.equal(await wallet.isAvailable(), false);
      }
    );
  });

  test("all 4 adapters return normalized not_installed WalletError for missing extensions or incomplete APIs", async () => {
    const sampleKey = Keypair.random().publicKey();
    const xdr = unsignedXDR(sampleKey);

    const missingAdapters = [
      new FreighterAdapter(),
      new XBullAdapter(),
      new AlbedoAdapter(),
      new MockWalletAdapter({ unavailable: true }),
    ];

    for (const adapter of missingAdapters) {
      assert.equal(await adapter.isAvailable(), false);
      const err = await expectWalletError(() => adapter.connect(), "not_installed");
      assert.equal(isWalletError(err), true);
      assert.equal(err.wallet, adapter.id);

      if (adapter.id !== "mock") {
        const addrErr = await expectWalletError(
          () => adapter.getAddress(),
          "not_installed"
        );
        assert.equal(isWalletError(addrErr), true);

        const signErr = await expectWalletError(
          () => adapter.signTransaction(xdr, signOptions()),
          "not_installed"
        );
        assert.equal(isWalletError(signErr), true);
      }
    }

    // Partial injected APIs lacking signing methods also report not_installed
    const partialFreighter = new FreighterAdapter({
      api: { getAddress: async () => ({ address: sampleKey }) },
    });
    assert.equal(await partialFreighter.isAvailable(), true);
    await expectWalletError(
      () => partialFreighter.signTransaction(xdr, signOptions()),
      "not_installed"
    );

    const partialXBull = new XBullAdapter({
      sdk: { getPublicKey: async () => sampleKey },
    });
    assert.equal(await partialXBull.isAvailable(), true);
    await expectWalletError(
      () => partialXBull.signTransaction(xdr, signOptions()),
      "not_installed"
    );

    const partialAlbedo = new AlbedoAdapter({
      provider: { publicKey: async () => ({ pubkey: sampleKey }) },
    });
    assert.equal(await partialAlbedo.isAvailable(), true);
    await expectWalletError(
      () => partialAlbedo.signTransaction(xdr, signOptions()),
      "not_installed"
    );
  });

  test("normalizes user-declined signing across string, Error, and object error shapes for all 4 adapters", async () => {
    const keypair = Keypair.random();
    const address = keypair.publicKey();
    const xdr = unsignedXDR(address);

    // MockWalletAdapter rejection
    const mockWallet = new MockWalletAdapter({ keypair, rejectSigning: true });
    await mockWallet.connect();
    const mockErr = await expectWalletError(
      () => mockWallet.signTransaction(xdr, signOptions()),
      "rejected"
    );
    assert.equal(isWalletError(mockErr), true);
    assert.equal(mockErr.wallet, "mock");

    const rejectionPayloads: readonly {
      label: string;
      mode: "resolve" | "reject";
      payload: unknown;
    }[] = [
      { label: "plain resolved string", mode: "resolve", payload: "User declined transaction" },
      { label: "object error string", mode: "resolve", payload: { error: "User rejected request" } },
      {
        label: "nested object error message",
        mode: "resolve",
        payload: { error: { message: "Operation cancelled by user" } },
      },
      { label: "thrown Error", mode: "reject", payload: new Error("User denied signing") },
      { label: "thrown string", mode: "reject", payload: "User refused signing" },
      {
        label: "thrown object with error",
        mode: "reject",
        payload: { error: "Signing not allowed by user" },
      },
    ];

    for (const shape of rejectionPayloads) {
      const freighter = new FreighterAdapter({
        api: {
          requestAccess: async () => ({ address }),
          getAddress: async () => ({ address }),
          signTransaction: async () => {
            if (shape.mode === "reject") throw shape.payload;
            return shape.payload;
          },
        },
      });
      await freighter.connect();
      const fErr = await expectWalletError(
        () => freighter.signTransaction(xdr, signOptions()),
        "rejected"
      );
      assert.equal(isWalletError(fErr), true, `freighter ${shape.label}`);
      assert.equal(fErr.wallet, "freighter");

      const xbull = new XBullAdapter({
        sdk: {
          connect: async () => ({ publicKey: address }),
          getPublicKey: async () => address,
          signXDR: async () => {
            if (shape.mode === "reject") throw shape.payload;
            return shape.payload;
          },
        },
      });
      await xbull.connect();
      const xErr = await expectWalletError(
        () => xbull.signTransaction(xdr, signOptions()),
        "rejected"
      );
      assert.equal(isWalletError(xErr), true, `xbull ${shape.label}`);
      assert.equal(xErr.wallet, "xbull");

      const albedo = new AlbedoAdapter({
        provider: {
          publicKey: async () => ({ pubkey: address }),
          tx: async () => {
            if (shape.mode === "reject") throw shape.payload;
            return shape.payload;
          },
        },
      });
      await albedo.connect();
      const aErr = await expectWalletError(
        () => albedo.signTransaction(xdr, signOptions()),
        "rejected"
      );
      assert.equal(isWalletError(aErr), true, `albedo ${shape.label}`);
      assert.equal(aErr.wallet, "albedo");
    }

    // Freighter boolean false from requestAccess maps to rejected
    const freighterDeclinedBool = new FreighterAdapter({
      api: {
        requestAccess: async () => false,
        getAddress: async () => ({ address }),
      },
    });
    await expectWalletError(() => freighterDeclinedBool.connect(), "rejected");
  });

  test("handles network passphrase reporting, fallbacks, and mismatch rejections across all 4 adapters", async () => {
    const keypair = Keypair.random();
    const address = keypair.publicKey();
    const xdr = unsignedXDR(address);

    // Freighter reports snake_case network_passphrase and gracefully handles throwing getNetwork
    const freighterSnake = new FreighterAdapter({
      api: {
        requestAccess: async () => ({ address }),
        getNetwork: async () => ({
          network: "PUBLIC",
          network_passphrase: Networks.PUBLIC,
        }),
        signTransaction: async (tx) => ({ signedTxXdr: tx }),
      },
    });
    const fConn = await freighterSnake.connect();
    assert.equal(fConn.network, "PUBLIC");
    assert.equal(fConn.networkPassphrase, Networks.PUBLIC);

    const freighterFallback = new FreighterAdapter({
      network: "TESTNET",
      networkPassphrase: TESTNET_PASSPHRASE,
      api: {
        requestAccess: async () => ({ address }),
        getNetwork: async () => {
          throw new Error("network lookup unavailable");
        },
        signTransaction: async (tx) => ({ signedTxXdr: tx }),
      },
    });
    const fFallbackConn = await freighterFallback.connect();
    assert.equal(fFallbackConn.address, address);
    assert.equal(fFallbackConn.network, undefined);

    // Freighter sign failure when wallet rejects due to wrong network
    const freighterMismatch = new FreighterAdapter({
      api: {
        requestAccess: async () => ({ address }),
        signTransaction: async () => ({
          error: "Network passphrase mismatch",
        }),
      },
    });
    await freighterMismatch.connect();
    await expectWalletError(
      () => freighterMismatch.signTransaction(xdr, signOptions()),
      "sign_failed"
    );

    // XBull reports configured network & passphrase and propagates sign mismatch
    let seenXBullPassphrase: string | undefined;
    const xbull = new XBullAdapter({
      network: "TESTNET",
      networkPassphrase: TESTNET_PASSPHRASE,
      sdk: {
        getPublicKey: async () => address,
        signXDR: async (tx, params) => {
          seenXBullPassphrase = params?.networkPassphrase;
          return { signedXDR: tx };
        },
      },
    });
    const xConn = await xbull.connect();
    assert.equal(xConn.network, "TESTNET");
    assert.equal(xConn.networkPassphrase, TESTNET_PASSPHRASE);
    await xbull.signTransaction(xdr, signOptions());
    assert.equal(seenXBullPassphrase, TESTNET_PASSPHRASE);
    await expectWalletError(
      () => xbull.signTransaction(xdr, { networkPassphrase: "   " }),
      "invalid_request"
    );

    // Albedo reports configured network & passphrase and honors explicit network override
    let seenAlbedoNetwork: string | undefined;
    const albedo = new AlbedoAdapter({
      network: "public",
      networkPassphrase: Networks.PUBLIC,
      provider: {
        publicKey: async () => ({ pubkey: address }),
        tx: async (params) => {
          seenAlbedoNetwork = params.network;
          return { signed_envelope_xdr: params.xdr };
        },
      },
    });
    const aConn = await albedo.connect();
    assert.equal(aConn.network, "public");
    assert.equal(aConn.networkPassphrase, Networks.PUBLIC);
    await albedo.signTransaction(xdr, signOptions());
    assert.equal(seenAlbedoNetwork, "public");
    await expectWalletError(
      () => albedo.signTransaction(xdr, { networkPassphrase: "" }),
      "invalid_request"
    );

    // MockWalletAdapter reports passphrase, catches address mismatch and fee-bump envelopes
    const mock = new MockWalletAdapter({
      keypair,
      networkPassphrase: Networks.PUBLIC,
    });
    const mConn = await mock.connect();
    assert.equal(mConn.networkPassphrase, Networks.PUBLIC);
    await expectWalletError(
      () =>
        mock.signTransaction(
          xdr,
          signOptions({ address: Keypair.random().publicKey() })
        ),
      "network_mismatch"
    );

    const feeKeypair = Keypair.random();
    const inner = TransactionBuilder.fromXDR(xdr, TESTNET_PASSPHRASE) as Transaction;
    inner.sign(keypair);
    const feeBump = TransactionBuilder.buildFeeBumpTransaction(
      feeKeypair.publicKey(),
      "200",
      inner,
      TESTNET_PASSPHRASE
    );
    await expectWalletError(
      () => mock.signTransaction(feeBump.toXDR(), signOptions()),
      "invalid_request"
    );
  });

  test("normalizes non-Error thrown values into WalletError with zero unhandled rejections", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      const address = Keypair.random().publicKey();
      const xdr = unsignedXDR(address);

      const nonErrorValues: readonly unknown[] = [
        "transport disconnected",
        42,
        0,
        { code: 500, detail: "internal error" },
        { message: "extension crashed" },
        { reason: "session expired" },
        { error: { reason: "hardware fault" } },
        null,
        undefined,
      ];

      for (const thrown of nonErrorValues) {
        const freighter = new FreighterAdapter({
          api: {
            requestAccess: async () => ({ address }),
            getAddress: async () => {
              throw thrown;
            },
            signTransaction: async () => {
              throw thrown;
            },
          },
        });
        await freighter.connect();
        const fSignErr = await expectWalletError(
          () => freighter.signTransaction(xdr, signOptions()),
          "sign_failed"
        );
        assert.equal(isWalletError(fSignErr), true);
        assert.equal(fSignErr.wallet, "freighter");
        assert.strictEqual(fSignErr.cause, thrown);

        const fAddrErr = await expectWalletError(
          () => freighter.getAddress(),
          "sign_failed"
        );
        assert.equal(isWalletError(fAddrErr), true);

        const xbull = new XBullAdapter({
          sdk: {
            connect: async () => ({ publicKey: address }),
            getPublicKey: async () => {
              throw thrown;
            },
            signXDR: async () => {
              throw thrown;
            },
          },
        });
        await xbull.connect();
        const xSignErr = await expectWalletError(
          () => xbull.signTransaction(xdr, signOptions()),
          "sign_failed"
        );
        assert.equal(isWalletError(xSignErr), true);
        assert.equal(xSignErr.wallet, "xbull");
        assert.strictEqual(xSignErr.cause, thrown);

        const xAddrErr = await expectWalletError(
          () => xbull.getAddress(),
          "sign_failed"
        );
        assert.equal(isWalletError(xAddrErr), true);

        const albedo = new AlbedoAdapter({
          provider: {
            publicKey: async () => ({ pubkey: address }),
            tx: async () => {
              throw thrown;
            },
          },
        });
        await albedo.connect();
        const aSignErr = await expectWalletError(
          () => albedo.signTransaction(xdr, signOptions()),
          "sign_failed"
        );
        assert.equal(isWalletError(aSignErr), true);
        assert.equal(aSignErr.wallet, "albedo");
        assert.strictEqual(aSignErr.cause, thrown);

        const albedoAddrFail = new AlbedoAdapter({
          provider: {
            publicKey: async () => {
              throw thrown;
            },
            tx: async () => ({ signed_envelope_xdr: xdr }),
          },
        });
        const aConnErr = await expectWalletError(
          () => albedoAddrFail.connect(),
          "sign_failed"
        );
        assert.equal(isWalletError(aConnErr), true);
      }

      // Already-normalized WalletError is preserved without double wrapping
      const preNormalized = new WalletError(
        "network_mismatch",
        "freighter",
        "wrong network"
      );
      const freighterPassthrough = new FreighterAdapter({
        api: {
          requestAccess: async () => ({ address }),
          signTransaction: async () => {
            throw preNormalized;
          },
        },
      });
      await freighterPassthrough.connect();
      const caught = await expectWalletError(
        () => freighterPassthrough.signTransaction(xdr, signOptions()),
        "network_mismatch"
      );
      assert.strictEqual(caught, preNormalized);

      // Flush macrotask queue to catch any delayed unhandled rejections
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(unhandled.length, 0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
