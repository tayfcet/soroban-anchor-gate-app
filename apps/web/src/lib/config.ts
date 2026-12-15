import { StrKey } from "@stellar/stellar-sdk";

export const DEFAULT_TESTNET_CONTRACT_ID =
  "CBIHLECKLMXYK6FPHSGGVYF6AHNFRHR3T5EIFIS3PFQDFKDQWNR25PHT";
export const DEFAULT_TESTNET_RPC_URL =
  "https://soroban-testnet.stellar.org";
export const DEFAULT_TESTNET_PASSPHRASE =
  "Test SDF Network ; September 2015";
export const DEFAULT_TESTNET_NATIVE_SAC =
  "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

export const DEFAULT_FUTURENET_RPC_URL =
  "https://rpc-futurenet.stellar.org";
export const DEFAULT_FUTURENET_PASSPHRASE =
  "Test SDF Future Network ; October 2022";
export const DEFAULT_MAINNET_RPC_URL =
  "https://mainnet.sorobanrpc.com";
export const DEFAULT_MAINNET_PASSPHRASE =
  "Public Global Stellar Network ; September 2015";

export const NETWORK_PREF_STORAGE_KEY = "soroban-anchor-network-pref";

export type NetworkPresetId = "testnet" | "futurenet" | "mainnet" | "custom";
export type NetworkDisplayLabel = "Testnet" | "Futurenet" | "Mainnet" | "Custom";

export interface NetworkPreset {
  id: Exclude<NetworkPresetId, "custom">;
  label: Exclude<NetworkDisplayLabel, "Custom">;
  rpcUrl: string;
  networkPassphrase: string;
}

export const NETWORK_PRESETS: Record<Exclude<NetworkPresetId, "custom">, NetworkPreset> = {
  testnet: {
    id: "testnet",
    label: "Testnet",
    rpcUrl: DEFAULT_TESTNET_RPC_URL,
    networkPassphrase: DEFAULT_TESTNET_PASSPHRASE,
  },
  futurenet: {
    id: "futurenet",
    label: "Futurenet",
    rpcUrl: DEFAULT_FUTURENET_RPC_URL,
    networkPassphrase: DEFAULT_FUTURENET_PASSPHRASE,
  },
  mainnet: {
    id: "mainnet",
    label: "Mainnet",
    rpcUrl: DEFAULT_MAINNET_RPC_URL,
    networkPassphrase: DEFAULT_MAINNET_PASSPHRASE,
  },
};

export interface SavedNetworkPreference {
  preset: NetworkPresetId;
  rpcUrl: string;
  networkPassphrase: string;
}

export interface RpcHealthResult {
  ok: boolean;
  status: string;
  latencyMs: number | null;
  latestLedger?: number;
  error?: string;
}

export interface AppConfig {
  contractId: string;
  rpcUrl: string;
  networkPassphrase: string;
  nativeSacTokenAddress: string;
}

export function validateContractId(contractId: string | undefined): string {
  if (!contractId || contractId.trim() === "") {
    throw new Error(
      "Contract ID is required. Please set NEXT_PUBLIC_ESCROW_CONTRACT_ID."
    );
  }
  const trimmed = contractId.trim();
  if (!StrKey.isValidContract(trimmed)) {
    throw new Error(
      `Invalid contract ID format: "${contractId}". Must be a valid 56-character Stellar StrKey contract address (starting with 'C').`
    );
  }
  return trimmed;
}

export function validateNetworkPassphrase(passphrase: string | undefined): string {
  if (!passphrase || passphrase.trim() === "") {
    throw new Error(
      "Stellar network passphrase is required. Please set NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE."
    );
  }
  return passphrase.trim();
}

export function validateRpcUrl(rpcUrl: string | undefined): string {
  if (!rpcUrl || !rpcUrl.startsWith("http")) {
    throw new Error(
      `Invalid Soroban RPC URL: "${rpcUrl}". Must be a valid HTTP or HTTPS endpoint.`
    );
  }
  return rpcUrl.trim();
}

export function getAppConfig(): AppConfig {
  if (
    process.env.NODE_ENV === "production" &&
    !process.env.NEXT_PUBLIC_ESCROW_CONTRACT_ID
  ) {
    throw new Error(
      "NEXT_PUBLIC_ESCROW_CONTRACT_ID is required in production environment."
    );
  }

  let rawContractId =
    process.env.NEXT_PUBLIC_ESCROW_CONTRACT_ID || DEFAULT_TESTNET_CONTRACT_ID;
  if (rawContractId === "CA..." || !StrKey.isValidContract(rawContractId.trim())) {
    rawContractId = DEFAULT_TESTNET_CONTRACT_ID;
  }
  const contractId = validateContractId(rawContractId);

  const rawRpcUrl =
    process.env.NEXT_PUBLIC_SOROBAN_RPC_URL || DEFAULT_TESTNET_RPC_URL;
  const rpcUrl = validateRpcUrl(rawRpcUrl);

  const rawPassphrase =
    process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE || DEFAULT_TESTNET_PASSPHRASE;
  const networkPassphrase = validateNetworkPassphrase(rawPassphrase);

  const nativeSacTokenAddress =
    process.env.NEXT_PUBLIC_TOKEN_SAC_ADDRESS || DEFAULT_TESTNET_NATIVE_SAC;

  return {
    contractId,
    rpcUrl,
    networkPassphrase,
    nativeSacTokenAddress,
  };
}

export function detectNetworkLabel(
  networkPassphrase: string | undefined,
  rpcUrl?: string
): NetworkDisplayLabel {
  const pass = (networkPassphrase ?? "").trim();
  const url = (rpcUrl ?? "").trim().toLowerCase();

  if (pass === DEFAULT_TESTNET_PASSPHRASE) {
    return url && url !== DEFAULT_TESTNET_RPC_URL.toLowerCase() ? "Custom" : "Testnet";
  }
  if (pass === DEFAULT_FUTURENET_PASSPHRASE) {
    return url && url !== DEFAULT_FUTURENET_RPC_URL.toLowerCase() ? "Custom" : "Futurenet";
  }
  if (pass === DEFAULT_MAINNET_PASSPHRASE) {
    return url && url !== DEFAULT_MAINNET_RPC_URL.toLowerCase() ? "Custom" : "Mainnet";
  }
  if (!pass && url) {
    if (url === DEFAULT_TESTNET_RPC_URL.toLowerCase()) return "Testnet";
    if (url === DEFAULT_FUTURENET_RPC_URL.toLowerCase()) return "Futurenet";
    if (url === DEFAULT_MAINNET_RPC_URL.toLowerCase()) return "Mainnet";
  }
  return "Custom";
}

function getBrowserStorage(storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null):
  Pick<Storage, "getItem" | "setItem" | "removeItem"> | null {
  if (storage !== undefined) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readSavedNetworkPreference(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null
): SavedNetworkPreference | null {
  const store = getBrowserStorage(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(NETWORK_PREF_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedNetworkPreference> | null;
    if (!parsed || typeof parsed !== "object") return null;
    if (
      parsed.preset !== "testnet" &&
      parsed.preset !== "futurenet" &&
      parsed.preset !== "mainnet" &&
      parsed.preset !== "custom"
    ) {
      return null;
    }
    const rpcUrl = validateRpcUrl(parsed.rpcUrl);
    const networkPassphrase = validateNetworkPassphrase(parsed.networkPassphrase);
    return {
      preset: parsed.preset,
      rpcUrl,
      networkPassphrase,
    };
  } catch {
    return null;
  }
}

export function saveNetworkPreference(
  pref: SavedNetworkPreference,
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null
): SavedNetworkPreference {
  const validated: SavedNetworkPreference = {
    preset: pref.preset,
    rpcUrl: validateRpcUrl(pref.rpcUrl),
    networkPassphrase: validateNetworkPassphrase(pref.networkPassphrase),
  };
  const store = getBrowserStorage(storage);
  if (store) {
    try {
      store.setItem(NETWORK_PREF_STORAGE_KEY, JSON.stringify(validated));
    } catch {
      // Ignore quota / security errors in restricted environments.
    }
  }
  return validated;
}

export async function measureRpcHealthLatency(
  rpcUrl: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  timeoutMs: number = 5000
): Promise<RpcHealthResult> {
  let validUrl: string;
  try {
    validUrl = validateRpcUrl(rpcUrl);
  } catch (err) {
    return {
      ok: false,
      status: "invalid-url",
      latencyMs: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (typeof fetchImpl !== "function") {
    return {
      ok: false,
      status: "unavailable",
      latencyMs: null,
      error: "Fetch API is unavailable in this environment.",
    };
  }

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  const startMs = typeof performance !== "undefined" ? performance.now() : Date.now();

  try {
    const response = await fetchImpl(validUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }),
      signal: controller?.signal,
    });
    const endMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    const latencyMs = Math.max(0, Math.round(endMs - startMs));

    if (!response.ok) {
      return {
        ok: false,
        status: `http-${response.status}`,
        latencyMs,
        error: `RPC returned HTTP ${response.status}`,
      };
    }

    const body = (await response.json()) as {
      result?: { status?: string; latestLedger?: number };
      error?: { message?: string };
    };

    if (body?.error) {
      return {
        ok: false,
        status: "rpc-error",
        latencyMs,
        error: body.error.message || "Unknown Soroban RPC error",
      };
    }

    const status = body?.result?.status ?? "healthy";
    return {
      ok: status === "healthy" || status === "ok",
      status,
      latencyMs,
      latestLedger:
        typeof body?.result?.latestLedger === "number" ? body.result.latestLedger : undefined,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    return {
      ok: false,
      status: isAbort ? "timeout" : "unreachable",
      latencyMs: null,
      error: isAbort
        ? `RPC health check timed out after ${timeoutMs} ms`
        : err instanceof Error
          ? err.message
          : String(err),
    };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
