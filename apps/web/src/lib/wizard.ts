import { StrKey } from "@stellar/stellar-sdk";
import { parseTokenAmount } from "./crypto";

export const WIZARD_STEPS = ["Token & Amount", "Recipient", "Timeout & Arbiter", "Review & Sign"] as const;
export const LAST_STEP = WIZARD_STEPS.length - 1;
export const WIZARD_DRAFT_STORAGE_KEY = "soroban-anchor-gate:escrow-wizard-draft:v1";

export interface WizardDraft {
  token: string;
  amount: string;
  beneficiary: string;
  lockDurationDays: string;
}

export type WizardStorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export interface WizardState {
  step: number;
  token: string;
  amount: string;
  /** Payer balance in base units, or null when unknown. */
  balance: bigint | null;
  beneficiary: string;
  routingInfo: string;
  lockDurationDays: string;
  /** Advisory only: disputes are resolved on-chain by the protocol admin. */
  arbiter: "protocol-admin";
}

export type WizardAction =
  | { type: "set"; field: "token" | "amount" | "beneficiary" | "routingInfo" | "lockDurationDays"; value: string }
  | { type: "setBalance"; balance: bigint | null }
  | { type: "hydrateDraft"; draft: Partial<WizardDraft> }
  | { type: "clearSensitive" }
  | { type: "next" }
  | { type: "back" }
  | { type: "goto"; step: number };

/** Extracts only non-PII draft fields safe for sessionStorage persistence (never routingInfo/IBAN). */
export function extractSafeWizardDraft(
  state: Pick<WizardState, "token" | "amount" | "beneficiary" | "lockDurationDays">
): WizardDraft {
  return {
    token: state.token,
    amount: state.amount,
    beneficiary: state.beneficiary,
    lockDurationDays: state.lockDurationDays,
  };
}

function resolveSessionStorage(storage?: WizardStorageLike | null): WizardStorageLike | null {
  if (storage !== undefined) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** Saves non-sensitive wizard fields to sessionStorage. Never persists plaintext IBAN/routing data. */
export function saveWizardDraft(
  state: Pick<WizardState, "token" | "amount" | "beneficiary" | "lockDurationDays">,
  storage?: WizardStorageLike | null
): boolean {
  const target = resolveSessionStorage(storage);
  if (!target) return false;
  try {
    const safeDraft = extractSafeWizardDraft(state);
    target.setItem(WIZARD_DRAFT_STORAGE_KEY, JSON.stringify(safeDraft));
    return true;
  } catch {
    return false;
  }
}

/** Loads and whitelists non-sensitive wizard draft fields from sessionStorage. */
export function loadWizardDraft(storage?: WizardStorageLike | null): Partial<WizardDraft> | null {
  const target = resolveSessionStorage(storage);
  if (!target) return null;
  try {
    const raw = target.getItem(WIZARD_DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const draft: Partial<WizardDraft> = {};
    if (typeof obj.token === "string") draft.token = obj.token;
    if (typeof obj.amount === "string") draft.amount = obj.amount;
    if (typeof obj.beneficiary === "string") draft.beneficiary = obj.beneficiary;
    if (typeof obj.lockDurationDays === "string") draft.lockDurationDays = obj.lockDurationDays;
    return Object.keys(draft).length > 0 ? draft : null;
  } catch {
    return null;
  }
}

/** Removes any persisted wizard draft from sessionStorage. */
export function clearWizardDraft(storage?: WizardStorageLike | null): void {
  const target = resolveSessionStorage(storage);
  if (!target) return;
  try {
    target.removeItem(WIZARD_DRAFT_STORAGE_KEY);
  } catch {
    // Ignore storage cleanup errors
  }
}

export function initialWizardState(token: string): WizardState {
  return {
    step: 0,
    token,
    amount: "",
    balance: null,
    beneficiary: "",
    routingInfo: "",
    lockDurationDays: "7",
    arbiter: "protocol-admin",
  };
}

/** Returns an error message for the given step, or null when it is valid. */
export function validateStep(state: WizardState, step: number): string | null {
  try {
    if (step === 0) {
      if (!StrKey.isValidContract(state.token)) return "Token must be a valid C... contract address";
      const base = parseTokenAmount(state.amount, 7);
      if (base <= 0n) return "Amount must be greater than zero";
      if (state.balance !== null && base > state.balance) return "Amount exceeds your available balance";
    } else if (step === 1) {
      const b = state.beneficiary;
      if (!StrKey.isValidEd25519PublicKey(b) && !StrKey.isValidContract(b)) {
        return "Recipient must be a valid Stellar public key or contract address";
      }
      if (state.routingInfo.trim() === "") return "Bank IBAN / routing details are required";
    } else if (step === 2) {
      const days = Number(state.lockDurationDays);
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        return "Lock duration must be a whole number of days between 1 and 365";
      }
    }
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return null;
}

export function wizardReducer(state: WizardState, action: WizardAction): WizardState {
  switch (action.type) {
    case "set":
      return { ...state, [action.field]: action.value };
    case "setBalance":
      return { ...state, balance: action.balance };
    case "hydrateDraft": {
      const { token, amount, beneficiary, lockDurationDays } = action.draft;
      return {
        ...state,
        token: typeof token === "string" && token.length > 0 ? token : state.token,
        amount: typeof amount === "string" ? amount : state.amount,
        beneficiary: typeof beneficiary === "string" ? beneficiary : state.beneficiary,
        lockDurationDays:
          typeof lockDurationDays === "string" && lockDurationDays.length > 0
            ? lockDurationDays
            : state.lockDurationDays,
        routingInfo: "",
      };
    }
    case "clearSensitive":
      return { ...state, routingInfo: "" };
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
