import {
  Account,
  Address,
  Contract,
  StrKey,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { parseTokenAmount } from "./crypto";
import type { EscrowTimelineStatus } from "@/components/EscrowTimeline";

export const SIMULATION_READ_SOURCE =
  "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";

export type OnChainEscrowStatus = "Funded" | "Disbursed" | "Refunded" | "Disputed";

export interface OnChainEscrowRecord {
  id: string;
  payer: string;
  beneficiary: string;
  token: string;
  amount: bigint;
  profileHashHex: string;
  status: OnChainEscrowStatus;
  unlockTimestamp: bigint;
}

export function parseNumericEscrowId(rawId: string): bigint | null {
  const trimmed = (rawId ?? "").trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const value = BigInt(trimmed);
  return value > 0n ? value : null;
}

export function buildGetEscrowContractCall(
  contractId: string,
  escrowId: bigint
): xdr.Operation {
  if (!contractId || !StrKey.isValidContract(contractId)) {
    throw new Error(`Invalid contract ID: "${contractId}"`);
  }
  if (escrowId < 0n) {
    throw new Error("escrowId cannot be negative");
  }
  const contract = new Contract(contractId);
  return contract.call("get_escrow", nativeToScVal(escrowId, { type: "u64" }));
}

function normalizeEscrowStatus(rawStatus: unknown): OnChainEscrowStatus {
  const candidate =
    typeof rawStatus === "string"
      ? rawStatus
      : Array.isArray(rawStatus) && rawStatus.length > 0
        ? String(rawStatus[0])
        : rawStatus && typeof rawStatus === "object"
          ? String(
              (rawStatus as { name?: unknown; tag?: unknown }).name ??
                (rawStatus as { tag?: unknown }).tag ??
                ""
            )
          : "";
  if (
    candidate === "Funded" ||
    candidate === "Disbursed" ||
    candidate === "Refunded" ||
    candidate === "Disputed"
  ) {
    return candidate;
  }
  return "Funded";
}

function normalizeAddressField(value: unknown): string {
  if (typeof value === "string") {
    return value.trim();
  }
  if (value && typeof (value as { toString?: () => string }).toString === "function") {
    return String((value as { toString: () => string }).toString()).trim();
  }
  return "";
}

function normalizeProfileHashHex(value: unknown): string {
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return Buffer.from(value).toString("hex");
  }
  if (typeof value === "string") {
    return value.trim().replace(/^0x/i, "").toLowerCase();
  }
  return "";
}

export function decodeOnChainEscrow(
  raw: unknown,
  id: string
): OnChainEscrowRecord | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  let decoded: unknown = raw;
  if (raw instanceof xdr.ScVal) {
    try {
      decoded = scValToNative(raw as xdr.ScVal);
    } catch {
      return null;
    }
  }
  if (!decoded || typeof decoded !== "object") {
    return null;
  }
  const obj = decoded as Record<string, unknown>;
  const payer = normalizeAddressField(obj.payer);
  const beneficiary = normalizeAddressField(obj.beneficiary);
  const token = normalizeAddressField(obj.token);
  if (!payer || !beneficiary || !token) {
    return null;
  }

  let amount = 0n;
  try {
    amount = BigInt((obj.amount as string | number | bigint | undefined) ?? 0);
  } catch {
    return null;
  }

  let unlockTimestamp = 0n;
  try {
    unlockTimestamp = BigInt(
      (obj.unlock_timestamp ?? obj.unlockTimestamp ?? 0) as string | number | bigint
    );
  } catch {
    unlockTimestamp = 0n;
  }

  return {
    id,
    payer,
    beneficiary,
    token,
    amount,
    profileHashHex: normalizeProfileHashHex(obj.profile_hash ?? obj.profileHashHex),
    status: normalizeEscrowStatus(obj.status),
    unlockTimestamp,
  };
}

export function mapOnChainStatusToTimeline(status: OnChainEscrowStatus): EscrowTimelineStatus {
  return status;
}

export type ReadSimulationServer = Pick<rpc.Server, "simulateTransaction">;

export async function fetchOnChainEscrow(
  server: ReadSimulationServer,
  contractId: string,
  escrowId: bigint,
  networkPassphrase: string
): Promise<OnChainEscrowRecord> {
  const op = buildGetEscrowContractCall(contractId, escrowId);
  const source = new Account(SIMULATION_READ_SOURCE, "0");
  const tx = new TransactionBuilder(source, {
    fee: "100",
    networkPassphrase,
  })
    .addOperation(op)
    .setTimeout(30)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(sim.error || "Failed to read escrow from Soroban RPC");
  }
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
    throw new Error(`Escrow #${escrowId.toString()} was not returned by Soroban RPC`);
  }
  const parsed = decodeOnChainEscrow(sim.result.retval, escrowId.toString());
  if (!parsed) {
    throw new Error(`Unable to decode on-chain record for escrow #${escrowId.toString()}`);
  }
  return parsed;
}

export interface EscrowFormData {
  payer: string;
  beneficiary: string;
  token: string;
  amount: string;
  lockDurationDays: string;
  routingInfo: string;
}

export interface ValidatedEscrowParams {
  payer: string;
  beneficiary: string;
  token: string;
  baseUnitsAmount: bigint;
  lockDurationSeconds: bigint;
  routingInfo: string;
}

export interface ConfirmedTransactionResult {
  hash: string;
  ledger: number;
  status: "SUCCESS";
  createdAt: number;
}

export function validateEscrowForm(data: EscrowFormData): ValidatedEscrowParams {
  if (!data.payer || !StrKey.isValidEd25519PublicKey(data.payer)) {
    throw new Error(
      `Invalid payer wallet address: "${data.payer}". Must be a valid 56-character Ed25519 G... address.`
    );
  }

  if (
    !data.beneficiary ||
    (!StrKey.isValidEd25519PublicKey(data.beneficiary) &&
      !StrKey.isValidContract(data.beneficiary))
  ) {
    throw new Error(
      `Invalid contractor/beneficiary address: "${data.beneficiary}". Must be a valid Stellar public key or contract address.`
    );
  }

  if (!data.token || !StrKey.isValidContract(data.token)) {
    throw new Error(
      `Invalid token contract address: "${data.token}". Must be a valid 56-character C... contract address.`
    );
  }

  const baseUnitsAmount = parseTokenAmount(data.amount, 7);
  if (baseUnitsAmount <= 0n) {
    throw new Error("Escrow amount must be strictly greater than zero");
  }

  const days = parseInt(data.lockDurationDays, 10);
  if (isNaN(days) || days <= 0 || days > 365) {
    throw new Error("Lock duration must be a positive integer between 1 and 365 days");
  }
  const lockDurationSeconds = BigInt(days * 86400);

  if (!data.routingInfo || data.routingInfo.trim() === "") {
    throw new Error("Beneficiary routing information cannot be empty");
  }

  return {
    payer: data.payer,
    beneficiary: data.beneficiary,
    token: data.token,
    baseUnitsAmount,
    lockDurationSeconds,
    routingInfo: data.routingInfo.trim(),
  };
}

export function verifyWalletNetwork(
  networkDetails: { network?: string; networkPassphrase?: string } | null | undefined,
  expectedPassphrase: string
): void {
  if (!networkDetails) {
    throw new Error(
      "Unable to verify Freighter wallet network. Please ensure Freighter is unlocked and set to Stellar Testnet."
    );
  }

  const connected = networkDetails.networkPassphrase || networkDetails.network || "";
  if (connected.trim() !== expectedPassphrase.trim()) {
    throw new Error(
      `Wallet network mismatch: Freighter is connected to "${connected}", but application requires "${expectedPassphrase}". Please switch Freighter to Stellar Testnet.`
    );
  }
}

export function buildEscrowContractCall(
  contractId: string,
  params: ValidatedEscrowParams,
  profileHashHex: string
): xdr.Operation {
  const hashBytes = Buffer.from(profileHashHex, "hex");
  if (hashBytes.length !== 32) {
    throw new Error(
      `Invalid profile hash length: expected 32 bytes (64 hex characters), got ${hashBytes.length}`
    );
  }

  const contract = new Contract(contractId);
  return contract.call(
    "create_escrow",
    new Address(params.payer).toScVal(),
    new Address(params.beneficiary).toScVal(),
    new Address(params.token).toScVal(),
    nativeToScVal(params.baseUnitsAmount, { type: "i128" }),
    xdr.ScVal.scvBytes(hashBytes),
    nativeToScVal(params.lockDurationSeconds, { type: "u64" })
  );
}

export function buildReleaseContractCall(
  contractId: string,
  escrowId: bigint,
  caller: string,
  anchorDisbursementAddress: string
): xdr.Operation {
  if (escrowId < 0n) {
    throw new Error("escrowId cannot be negative");
  }
  if (!StrKey.isValidEd25519PublicKey(caller) && !StrKey.isValidContract(caller)) {
    throw new Error(`Invalid caller address: "${caller}"`);
  }
  if (
    !StrKey.isValidEd25519PublicKey(anchorDisbursementAddress) &&
    !StrKey.isValidContract(anchorDisbursementAddress)
  ) {
    throw new Error(
      `Invalid anchor disbursement address: "${anchorDisbursementAddress}"`
    );
  }

  const contract = new Contract(contractId);
  return contract.call(
    "release_to_anchor",
    nativeToScVal(escrowId, { type: "u64" }),
    new Address(caller).toScVal(),
    new Address(anchorDisbursementAddress).toScVal()
  );
}

export function buildRefundContractCall(
  contractId: string,
  escrowId: bigint
): xdr.Operation {
  if (escrowId < 0n) {
    throw new Error("escrowId cannot be negative");
  }
  const contract = new Contract(contractId);
  return contract.call("refund", nativeToScVal(escrowId, { type: "u64" }));
}

export function buildResolveDisputeContractCall(
  contractId: string,
  escrowId: bigint,
  caller: string,
  payerBps: number,
  beneficiaryBps: number
): xdr.Operation {
  if (escrowId < 0n) {
    throw new Error("escrowId cannot be negative");
  }
  if (!StrKey.isValidEd25519PublicKey(caller) && !StrKey.isValidContract(caller)) {
    throw new Error(`Invalid caller address: "${caller}"`);
  }
  if (payerBps < 0 || beneficiaryBps < 0 || payerBps + beneficiaryBps !== 10000) {
    throw new Error("Basis points must sum to exactly 10,000 (100%)");
  }

  const contract = new Contract(contractId);
  return contract.call(
    "resolve_dispute",
    nativeToScVal(escrowId, { type: "u64" }),
    new Address(caller).toScVal(),
    nativeToScVal(payerBps, { type: "u32" }),
    nativeToScVal(beneficiaryBps, { type: "u32" })
  );
}

export async function buildInitialTransaction(
  server: rpc.Server,
  sourceAddress: string,
  operation: xdr.Operation,
  networkPassphrase: string,
  baseFee: string = "100000"
): Promise<Transaction> {
  const account = await server.getAccount(sourceAddress);

  return new TransactionBuilder(account, {
    fee: baseFee,
    networkPassphrase,
  })
    .addOperation(operation)
    .setTimeout(300)
    .build();
}

export async function simulateAndPrepareTransaction(
  server: rpc.Server,
  tx: Transaction
): Promise<{ preparedTx: Transaction; simulation: rpc.Api.SimulateTransactionResponse }> {
  const sim = await server.simulateTransaction(tx);

  if (rpc.Api.isSimulationError(sim)) {
    const errorDetails = sim.error || "Simulation rejected by Soroban host";
    throw new Error(`Soroban transaction simulation failed: ${errorDetails}`);
  }

  if (!rpc.Api.isSimulationSuccess(sim)) {
    throw new Error("Soroban transaction simulation did not return a successful state");
  }

  const preparedTx = rpc.assembleTransaction(tx, sim).build();
  return { preparedTx, simulation: sim };
}

export async function submitSignedTransaction(
  server: rpc.Server,
  signedTxXdr: string,
  networkPassphrase: string
): Promise<string> {
  if (!signedTxXdr || signedTxXdr.trim() === "") {
    throw new Error("Signed transaction XDR is empty or invalid");
  }

  const signedTx = TransactionBuilder.fromXDR(signedTxXdr, networkPassphrase);
  const sendResponse = await server.sendTransaction(signedTx);

  if (sendResponse.status === "ERROR") {
    const msg =
      sendResponse.errorResult?.toXDR("base64") ||
      sendResponse.diagnosticEvents?.map((e) => e.toString()).join("; ") ||
      "Unknown RPC error";
    throw new Error(`Transaction submission failed with RPC error: ${msg}`);
  }

  if (!sendResponse.hash) {
    throw new Error("RPC sendTransaction response did not return a transaction hash");
  }

  return sendResponse.hash;
}

export async function pollTransactionConfirmation(
  server: rpc.Server,
  hash: string,
  maxAttempts: number = 30,
  intervalMs: number = 2000
): Promise<ConfirmedTransactionResult> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const txStatus = await server.getTransaction(hash);

    if (txStatus.status === "SUCCESS") {
      return {
        hash,
        ledger: txStatus.latestLedger,
        status: "SUCCESS",
        createdAt: txStatus.createdAt || Date.now(),
      };
    }

    if (txStatus.status === "FAILED") {
      const resultXdr = txStatus.resultXdr?.toXDR("base64") || "Unknown result";
      throw new Error(
        `Transaction failed onchain in ledger ${txStatus.latestLedger}. Result: ${resultXdr}`
      );
    }

    // Status is "NOT_FOUND" while pending inclusion in block
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw new Error(
    `Transaction ${hash} confirmation timed out after ${
      (maxAttempts * intervalMs) / 1000
    }s. Please check Stellar Expert for ledger finality.`
  );
}
