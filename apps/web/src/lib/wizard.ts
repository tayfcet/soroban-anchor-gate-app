import { StrKey } from "@stellar/stellar-sdk";
import { parseTokenAmount } from "./crypto";

export const WIZARD_STEPS = ["Token & Amount", "Recipient", "Timeout & Arbiter", "Review & Sign"] as const;
export const LAST_STEP = WIZARD_STEPS.length - 1;
export const MAX_STREAM_DURATION_SECS = 365 * 86400;

export type WizardMode = "escrow" | "stream";

export interface WizardState {
  step: number;
  mode: WizardMode;
  token: string;
  amount: string;
  streamRatePerSec: string;
  streamDurationSecs: string;
  /** Payer balance in base units, or null when unknown. */
  balance: bigint | null;
  beneficiary: string;
  routingInfo: string;
  lockDurationDays: string;
  /** Advisory only: disputes are resolved on-chain by the protocol admin. */
  arbiter: "protocol-admin";
}

export type WizardAction =
  | {
      type: "set";
      field:
        | "token"
        | "amount"
        | "streamRatePerSec"
        | "streamDurationSecs"
        | "beneficiary"
        | "routingInfo"
        | "lockDurationDays";
      value: string;
    }
  | { type: "setMode"; mode: WizardMode }
  | { type: "setBalance"; balance: bigint | null }
  | { type: "next" }
  | { type: "back" }
  | { type: "goto"; step: number };

export function initialWizardState(token: string): WizardState {
  return {
    step: 0,
    mode: "escrow",
    token,
    amount: "",
    streamRatePerSec: "",
    streamDurationSecs: "3600",
    balance: null,
    beneficiary: "",
    routingInfo: "",
    lockDurationDays: "7",
    arbiter: "protocol-admin",
  };
}

export function formatBaseUnits(amount: bigint, decimals: number = 7): string {
  const neg = amount < 0n;
  const abs = neg ? -amount : amount;
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  const frac = abs % scale;
  if (frac === 0n) return `${neg ? "-" : ""}${whole}`;
  const fracStr = frac.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}.${fracStr}`;
}

export function computeStreamTotalDeposit(
  ratePerSec: string,
  durationSecs: string,
  decimals: number = 7
): bigint {
  const rateBase = parseTokenAmount(ratePerSec, decimals);
  if (rateBase <= 0n) {
    throw new Error("Stream rate must be greater than zero");
  }
  const trimmedDuration = durationSecs.trim();
  if (!/^\d+$/.test(trimmedDuration)) {
    throw new Error("Stream duration must be a whole number of seconds");
  }
  const durationNum = Number(trimmedDuration);
  if (!Number.isSafeInteger(durationNum) || durationNum < 1 || durationNum > MAX_STREAM_DURATION_SECS) {
    throw new Error(`Stream duration must be between 1 and ${MAX_STREAM_DURATION_SECS} seconds`);
  }
  return rateBase * BigInt(durationNum);
}

/** Returns an error message for the given step, or null when it is valid. */
export function validateStep(state: WizardState, step: number): string | null {
  try {
    if (step === 0) {
      if (!StrKey.isValidContract(state.token)) return "Token must be a valid C... contract address";
      if (state.mode === "stream") {
        const totalDeposit = computeStreamTotalDeposit(
          state.streamRatePerSec,
          state.streamDurationSecs,
          7
        );
        if (state.balance !== null && totalDeposit > state.balance) {
          return "Total stream deposit exceeds your available balance";
        }
      } else {
        const base = parseTokenAmount(state.amount, 7);
        if (base <= 0n) return "Amount must be greater than zero";
        if (state.balance !== null && base > state.balance) return "Amount exceeds your available balance";
      }
    } else if (step === 1) {
      const b = state.beneficiary;
      if (!StrKey.isValidEd25519PublicKey(b) && !StrKey.isValidContract(b)) {
        return "Recipient must be a valid Stellar public key or contract address";
      }
      if (state.mode === "escrow" && state.routingInfo.trim() === "") {
        return "Bank IBAN / routing details are required";
      }
    } else if (step === 2) {
      if (state.mode === "stream") {
        computeStreamTotalDeposit(state.streamRatePerSec, state.streamDurationSecs, 7);
      } else {
        const days = Number(state.lockDurationDays);
        if (!Number.isInteger(days) || days < 1 || days > 365) {
          return "Lock duration must be a whole number of days between 1 and 365";
        }
      }
    }
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return null;
}

export function wizardReducer(state: WizardState, action: WizardAction): WizardState {
  switch (action.type) {
    case "set": {
      const nextState = { ...state, [action.field]: action.value };
      if (
        nextState.mode === "stream" &&
        (action.field === "streamRatePerSec" || action.field === "streamDurationSecs")
      ) {
        try {
          const total = computeStreamTotalDeposit(
            nextState.streamRatePerSec,
            nextState.streamDurationSecs,
            7
          );
          nextState.amount = formatBaseUnits(total, 7);
        } catch {
          nextState.amount = "";
        }
      }
      return nextState;
    }
    case "setMode": {
      const nextState: WizardState = { ...state, mode: action.mode };
      if (action.mode === "stream") {
        try {
          const total = computeStreamTotalDeposit(
            nextState.streamRatePerSec,
            nextState.streamDurationSecs,
            7
          );
          nextState.amount = formatBaseUnits(total, 7);
        } catch {
          nextState.amount = "";
        }
      }
      return nextState;
    }
    case "setBalance":
      return { ...state, balance: action.balance };
    case "next":
      if (state.step >= LAST_STEP || validateStep(state, state.step) !== null) return state;
      return { ...state, step: state.step + 1 };
    case "back":
      return state.step > 0 ? { ...state, step: state.step - 1 } : state;
    case "goto": {
      // Jumping forward requires every earlier step to be valid.
      if (action.step < 0 || action.step > LAST_STEP) return state;
      for (let s = 0; s < action.step; s++) if (validateStep(state, s) !== null) return state;
      return { ...state, step: action.step };
    }
  }
}
