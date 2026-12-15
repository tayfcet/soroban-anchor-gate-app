import * as React from "react";
import { rpc } from "@stellar/stellar-sdk";
import {
  DEFAULT_TESTNET_CONTRACT_ID,
  DEFAULT_TESTNET_NATIVE_SAC,
  DEFAULT_TESTNET_PASSPHRASE,
  getAppConfig,
} from "./config";
import {
  fetchOnChainEscrow,
  parseNumericEscrowId,
  type OnChainEscrowRecord,
  type ReadSimulationServer,
} from "./transaction";

export interface DemoEscrowPreset extends OnChainEscrowRecord {
  txHash: string;
  anchorId: string;
  tokenSymbol: string;
}

const DEMO_UNLOCK_FUTURE_SEC = 1_893_456_000n;
const DEMO_PAYER_ADDRESS = "GCFIOX77D2ZYIUKXPLGVV7XEAVCWK2G5PSE6BEEGHICVPPD26SPRPPVB";

export const DEMO_ESCROW_RECORDS: Record<string, DemoEscrowPreset> = {
  "E-001": {
    id: "E-001",
    payer: DEMO_PAYER_ADDRESS,
    beneficiary: "GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR",
    token: DEFAULT_TESTNET_NATIVE_SAC,
    amount: 10_000_000_000n,
    profileHashHex: "9f2c1b7d4e6a8c0d2f4b6a8c0e2d4f6a8b0c2e4d6f8a0b2c4d6e8f0a2b4c6d8e",
    status: "Funded",
    unlockTimestamp: DEMO_UNLOCK_FUTURE_SEC,
    txHash: "9f2c1b7d4e6a8c0d2f4b6a8c0e2d4f6a8b0c2e4d6f8a0b2c4d6e8f0a2b4c6d8e",
    anchorId: "anchor-sep24-001",
    tokenSymbol: "XLM",
  },
  "E-002": {
    id: "E-002",
    payer: DEMO_PAYER_ADDRESS,
    beneficiary: "GCATS5YOVB6ROX2WUNKGNQ2MP3GMXDMKSG2O4N5CLX3A6W4PZGZZI55U",
    token: DEFAULT_TESTNET_CONTRACT_ID,
    amount: 5_000_000_000n,
    profileHashHex: "3a4b5c6d7e8f901234567890abcdef1234567890abcdef1234567890abcdef12",
    status: "Disbursed",
    unlockTimestamp: DEMO_UNLOCK_FUTURE_SEC,
    txHash: "3a4b5c6d7e8f901234567890abcdef1234567890abcdef1234567890abcdef12",
    anchorId: "anchor-sep24-002",
    tokenSymbol: "USDC",
  },
  "E-003": {
    id: "E-003",
    payer: DEMO_PAYER_ADDRESS,
    beneficiary: "GDWUSKGGFDI4FRXK5EBTRECZSVQSSWJHHJOGH6JWG3AUMFFMQ435DIAG",
    token: DEFAULT_TESTNET_NATIVE_SAC,
    amount: 20_000_000_000n,
    profileHashHex: "7c8d9e0f1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5",
    status: "Disputed",
    unlockTimestamp: DEMO_UNLOCK_FUTURE_SEC,
    txHash: "7c8d9e0f1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5",
    anchorId: "anchor-sep24-003",
    tokenSymbol: "XLM",
  },
  "E-004": {
    id: "E-004",
    payer: DEMO_PAYER_ADDRESS,
    beneficiary: "GDFJHLAXAUMHA4OWPOB4P7YO72AQR2HMIUYFOXLXE2DZGM633K7HZDQP",
    token: DEFAULT_TESTNET_CONTRACT_ID,
    amount: 7_500_000_000n,
    profileHashHex: "11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff",
    status: "Refunded",
    unlockTimestamp: DEMO_UNLOCK_FUTURE_SEC,
    txHash: "11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff",
    anchorId: "anchor-sep24-004",
    tokenSymbol: "USDC",
  },
  "E-005": {
    id: "E-005",
    payer: DEMO_PAYER_ADDRESS,
    beneficiary: "GBXHUHG5FGYLPD6RHL2MKWMP572O6KUXCZXDZJXS4T57ZTMAKBN7DWXN",
    token: DEFAULT_TESTNET_NATIVE_SAC,
    amount: 15_000_000_000n,
    profileHashHex: "ffeeddccbbaa00998877665544332211ffeeddccbbaa00998877665544332211",
    status: "Funded",
    unlockTimestamp: DEMO_UNLOCK_FUTURE_SEC,
    txHash: "ffeeddccbbaa00998877665544332211ffeeddccbbaa00998877665544332211",
    anchorId: "anchor-sep24-005",
    tokenSymbol: "XLM",
  },
};

export function resolveDemoEscrowFallback(escrowId: string): DemoEscrowPreset {
  const key = escrowId.trim().toUpperCase();
  if (DEMO_ESCROW_RECORDS[key]) {
    return DEMO_ESCROW_RECORDS[key];
  }
  return {
    ...DEMO_ESCROW_RECORDS["E-001"],
    id: escrowId,
  };
}

export function formatTokenBaseUnits(amount: bigint, decimals: number = 7): string {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(decimals, "0");
  return `${negative ? "-" : ""}${whole.toString()}.${frac}`;
}

export function resolveTokenCode(tokenContract: string, nativeSac: string): string {
  if (tokenContract === nativeSac) return "XLM";
  return "USDC";
}

export type EscrowDetailSource = "live" | "demo" | "fallback";

export interface EscrowDetailState {
  loading: boolean;
  source: EscrowDetailSource;
  record: OnChainEscrowRecord;
  error: string | null;
  tokenCode: string;
}

export interface UseOnChainEscrowOptions {
  server?: ReadSimulationServer;
  contractId?: string;
  networkPassphrase?: string;
  rpcUrl?: string;
  nativeSacTokenAddress?: string;
}

export function isDemoEscrowId(escrowId: string): boolean {
  return parseNumericEscrowId(escrowId) === null;
}

export function buildInitialEscrowDetailState(
  escrowId: string,
  nativeSac: string
): EscrowDetailState {
  const fallback = resolveDemoEscrowFallback(escrowId);
  if (isDemoEscrowId(escrowId)) {
    return {
      loading: false,
      source: "demo",
      record: fallback,
      error: null,
      tokenCode: fallback.tokenSymbol,
    };
  }
  return {
    loading: true,
    source: "fallback",
    record: fallback,
    error: null,
    tokenCode: resolveTokenCode(fallback.token, nativeSac),
  };
}

export function useOnChainEscrowDetail(
  escrowId: string,
  options: UseOnChainEscrowOptions = {}
): EscrowDetailState & { retry: () => void } {
  const appConfig = React.useMemo(() => {
    try {
      return getAppConfig();
    } catch {
      return {
        contractId: DEFAULT_TESTNET_CONTRACT_ID,
        rpcUrl: "https://soroban-testnet.stellar.org",
        networkPassphrase: DEFAULT_TESTNET_PASSPHRASE,
        nativeSacTokenAddress: DEFAULT_TESTNET_NATIVE_SAC,
      };
    }
  }, []);

  const contractId = options.contractId ?? appConfig.contractId;
  const rpcUrl = options.rpcUrl ?? appConfig.rpcUrl;
  const networkPassphrase = options.networkPassphrase ?? appConfig.networkPassphrase;
  const nativeSac = options.nativeSacTokenAddress ?? appConfig.nativeSacTokenAddress;
  const numericId = parseNumericEscrowId(escrowId);

  const [attempt, setAttempt] = React.useState(0);
  const [state, setState] = React.useState<EscrowDetailState>(() =>
    buildInitialEscrowDetailState(escrowId, nativeSac)
  );

  const retry = React.useCallback(() => {
    if (numericId === null) return;
    setState((prev) => ({
      ...prev,
      loading: true,
      error: null,
    }));
    setAttempt((n) => n + 1);
  }, [numericId]);

  React.useEffect(() => {
    if (numericId === null) {
      return;
    }

    let cancelled = false;
    const server =
      options.server ??
      new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });

    fetchOnChainEscrow(server, contractId, numericId, networkPassphrase)
      .then((record) => {
        if (cancelled) return;
        setState({
          loading: false,
          source: "live",
          record,
          error: null,
          tokenCode: resolveTokenCode(record.token, nativeSac),
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        const fallback = resolveDemoEscrowFallback(escrowId);
        setState({
          loading: false,
          source: "fallback",
          record: fallback,
          error: message,
          tokenCode: fallback.tokenSymbol,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [escrowId, numericId, contractId, rpcUrl, networkPassphrase, nativeSac, options.server, attempt]);

  return { ...state, retry };
}
