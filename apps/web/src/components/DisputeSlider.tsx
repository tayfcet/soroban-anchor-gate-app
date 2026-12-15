"use client";

import * as React from "react";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Scale } from "lucide-react";

export const MAX_BPS = 10000;
export const SLIDER_STEP = 500;
export const PAGE_STEP = 1000;
export const DEFAULT_PAYER_BPS = 6000;

export function clampBps(bps: number): number {
  if (!Number.isFinite(bps)) return 0;
  return Math.min(Math.max(Math.round(bps), 0), MAX_BPS);
}

export function applySliderKeyStep(
  currentBps: number,
  key: string,
  step = SLIDER_STEP,
  pageStep = PAGE_STEP
): number | null {
  const safe = clampBps(currentBps);
  switch (key) {
    case "ArrowRight":
    case "ArrowUp":
      return clampBps(safe + step);
    case "ArrowLeft":
    case "ArrowDown":
      return clampBps(safe - step);
    case "PageUp":
      return clampBps(safe + pageStep);
    case "PageDown":
      return clampBps(safe - pageStep);
    case "Home":
      return 0;
    case "End":
      return MAX_BPS;
    default:
      return null;
  }
}

export function parsePercentInputToBps(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const pct = Number(trimmed);
  if (!Number.isFinite(pct)) return null;
  return clampBps(pct * 100);
}

export interface DisputeSplit {
  payerPct: number;
  beneficiaryPct: number;
}

export interface SplitValidation {
  valid: boolean;
  error?: string;
}

export interface DisputeEvidence {
  url: string;
  description: string;
}

export type DisputeStatus = "idle" | "submitting" | "success" | "error";

export interface DisputeState {
  escrowId: string;
  payer: string;
  beneficiary: string;
  payerClaim: string;
  beneficiaryClaim: string;
  evidence: DisputeEvidence[];
  payerBps: number;
  beneficiaryBps: number;
  status: DisputeStatus;
  error: string | null;
  txHash: string | null;
}

export type DisputeAction =
  | { type: "setRatio"; payerBps: number }
  | { type: "submitRequest" }
  | { type: "submitSuccess"; txHash: string }
  | { type: "submitFailure"; error: string }
  | { type: "reset" }
  | { type: "addEvidence"; evidence: DisputeEvidence };

export function computeSplit(payerBps: number): DisputeSplit {
  const p = Math.min(Math.max(payerBps, 0), MAX_BPS);
  return { payerPct: p / 100, beneficiaryPct: (MAX_BPS - p) / 100 };
}

export function validateSplit(
  payerBps: number,
  beneficiaryBps: number
): SplitValidation {
  if (payerBps < 0 || beneficiaryBps < 0) {
    return { valid: false, error: "Shares must be non-negative" };
  }
  if (payerBps + beneficiaryBps !== MAX_BPS) {
    return {
      valid: false,
      error: `Shares must sum to 100% (${MAX_BPS} basis points)`,
    };
  }
  return { valid: true };
}

export function formatBps(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`;
}

export function initialDisputeState(
  overrides?: Partial<DisputeState>
): DisputeState {
  const state: DisputeState = {
    escrowId: "3",
    payer: "GAAAAA1111111111111111111111111111111111111111111111111111",
    beneficiary: "GBBBBB2222222222222222222222222222222222222222222222222222",
    payerClaim:
      "The beneficiary failed to deliver the agreed milestone by the deadline.",
    beneficiaryClaim:
      "The work was completed per contract; the payer released funds prematurely.",
    evidence: [
      {
        url: "https://example.com/evidence/invoice-1024.pdf",
        description: "Milestone invoice",
      },
      {
        url: "https://example.com/evidence/delivery-proof.pdf",
        description: "Delivery proof",
      },
    ],
    payerBps: DEFAULT_PAYER_BPS,
    beneficiaryBps: MAX_BPS - DEFAULT_PAYER_BPS,
    status: "idle",
    error: null,
    txHash: null,
  };
  const merged = { ...state, ...overrides };
  return { ...merged, beneficiaryBps: MAX_BPS - merged.payerBps };
}

export function disputeReducer(state: DisputeState, action: DisputeAction): DisputeState {
  switch (action.type) {
    case "setRatio": {
      const payerBps = Math.min(Math.max(action.payerBps, 0), MAX_BPS);
      return {
        ...state,
        payerBps,
        beneficiaryBps: MAX_BPS - payerBps,
        status: "idle",
        error: null,
      };
    }
    case "submitRequest":
      return { ...state, status: "submitting", error: null, txHash: null };
    case "submitSuccess":
      return { ...state, status: "success", txHash: action.txHash, error: null };
    case "submitFailure":
      return { ...state, status: "error", error: action.error, txHash: null };
    case "addEvidence":
      return { ...state, evidence: [...state.evidence, action.evidence] };
    case "reset":
      return initialDisputeState();
    default:
      return state;
  }
}

export interface DisputeSliderProps {
  payerBps: number;
  onChange: (payerBps: number) => void;
  className?: string;
}

export function DisputeSlider({
  payerBps,
  onChange,
  className,
}: DisputeSliderProps) {
  const safePayerBps = clampBps(payerBps);
  const { payerPct, beneficiaryPct } = computeSplit(safePayerBps);
  const formattedPct = String(Number(payerPct.toFixed(2)));
  const [draftInput, setDraftInput] = React.useState<string | null>(null);
  const sliderId = React.useId();
  const inputId = React.useId();

  const handleSliderKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const nextBps = applySliderKeyStep(safePayerBps, e.key);
    if (nextBps === null) return;
    e.preventDefault();
    setDraftInput(null);
    onChange(nextBps);
  };

  const handleNumericChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    setDraftInput(raw);
    const parsedBps = parsePercentInputToBps(raw);
    if (parsedBps === null) return;
    const numeric = Number(raw.trim());
    if (Number.isFinite(numeric) && (numeric < 0 || numeric > 100)) {
      setDraftInput(String(Number((parsedBps / 100).toFixed(2))));
    }
    onChange(parsedBps);
  };

  const handleNumericBlur = () => {
    setDraftInput(null);
  };

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle className="flex items-center gap-1.5">
          <Scale className="w-4 h-4 text-primary" aria-hidden="true" />
          Settlement Split
        </CardTitle>
        <CardDescription>
          Adjust how the contested escrow is divided between payer and beneficiary.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>Payer share</span>
            <span className="font-semibold text-foreground">{payerPct.toFixed(2)}%</span>
          </div>
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>Beneficiary share</span>
            <span className="font-semibold text-foreground">{beneficiaryPct.toFixed(2)}%</span>
          </div>
        </div>
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <label htmlFor={inputId} className="text-xs font-medium text-muted-foreground">
              Payer share (%)
            </label>
            <input
              id={inputId}
              type="number"
              min={0}
              max={100}
              step={1}
              value={draftInput ?? formattedPct}
              onFocus={() => setDraftInput(formattedPct)}
              onChange={handleNumericChange}
              onBlur={handleNumericBlur}
              aria-label="Payer share percentage"
              className="w-24 rounded-md border border-input bg-background px-2.5 py-1 text-right font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            />
          </div>
          <label htmlFor={sliderId} className="sr-only">
            Settlement split percentage for payer
          </label>
          <input
            id={sliderId}
            type="range"
            min="0"
            max={MAX_BPS}
            step={SLIDER_STEP}
            value={safePayerBps}
            onChange={(e) => {
              setDraftInput(null);
              onChange(clampBps(Number(e.target.value)));
            }}
            onKeyDown={handleSliderKeyDown}
            aria-label="Settlement split percentage for payer"
            aria-valuemin={0}
            aria-valuemax={MAX_BPS}
            aria-valuenow={safePayerBps}
            aria-valuetext={`${payerPct.toFixed(0)}% payer, ${beneficiaryPct.toFixed(0)}% beneficiary`}
            className="w-full accent-primary h-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
          />
          <div className="flex justify-between text-[10px] text-muted-foreground font-mono" aria-hidden="true">
            <span>0%</span>
            <span>50%</span>
            <span>100%</span>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          The split is encoded in basis points and must sum to 100%.
        </p>
      </CardContent>
    </Card>
  );
}

DisputeSlider.displayName = "DisputeSlider";
