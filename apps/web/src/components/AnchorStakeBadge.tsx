"use client";

import * as React from "react";
import { Keypair, StrKey, rpc } from "@stellar/stellar-sdk";
import { ShieldCheck, ShieldAlert, Clock, Search } from "lucide-react";
import { getAppConfig } from "@/lib/config";
import {
  buildGetAnchorStakeCall,
  buildInitialTransaction,
  decodeAnchorStake,
  evaluateAnchorStakeStatus,
  formatStakeBaseUnits,
  type AnchorStakeEvaluation,
} from "@/lib/transaction";

export interface AnchorStakeBadgeProps {
  /** Anchor address to evaluate (optional; when omitted, users can query any G.../C... address). */
  anchorAddress?: string;
  /** Pre-evaluated state (useful for deterministic previews and unit tests). */
  initialEvaluation?: AnchorStakeEvaluation | null;
  /** Optional custom stake lookup callback (overrides live Soroban RPC simulation). */
  lookupStake?: (anchorAddress: string) => Promise<AnchorStakeEvaluation>;
  /** Show interactive lookup input box (defaults to true). */
  allowLookup?: boolean;
  className?: string;
}

const PILL_STYLES: Record<AnchorStakeEvaluation["status"], string> = {
  active: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30",
  "cooldown-elapsed": "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30",
  unbonded: "bg-muted text-muted-foreground border-border",
};

const PILL_LABELS: Record<AnchorStakeEvaluation["status"], string> = {
  active: "Bonded Collateral",
  "cooldown-elapsed": "Cooldown Elapsed",
  unbonded: "Unbonded",
};

function formatCooldownRemaining(secs: bigint): string {
  if (secs <= 0n) return "0h remaining";
  const hours = Number(secs / 3600n);
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return days > 0 ? `${days}d ${remHours}h lock` : `${remHours}h lock`;
}

async function defaultRpcStakeLookup(anchorAddress: string): Promise<AnchorStakeEvaluation> {
  const cfg = getAppConfig();
  const server = new rpc.Server(cfg.rpcUrl);
  const source = StrKey.isValidEd25519PublicKey(anchorAddress)
    ? anchorAddress
    : Keypair.random().publicKey();
  const op = buildGetAnchorStakeCall(cfg.contractId, anchorAddress);
  const tx = await buildInitialTransaction(server, source, op, cfg.networkPassphrase);
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    return evaluateAnchorStakeStatus(null);
  }
  const decoded = decodeAnchorStake(sim.result.retval);
  return evaluateAnchorStakeStatus(decoded);
}

export function AnchorStakeBadge({
  anchorAddress = "",
  initialEvaluation = null,
  lookupStake = defaultRpcStakeLookup,
  allowLookup = true,
  className = "",
}: AnchorStakeBadgeProps) {
  const [queryInput, setQueryInput] = React.useState(anchorAddress);
  const [evaluation, setEvaluation] = React.useState<AnchorStakeEvaluation | null>(initialEvaluation);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const inputId = React.useId();

  const runLookup = React.useCallback(
    async (target: string) => {
      const trimmed = target.trim();
      if (!StrKey.isValidEd25519PublicKey(trimmed) && !StrKey.isValidContract(trimmed)) {
        setError("Enter a valid Stellar anchor address (G... or C...).");
        return;
      }
      setError(null);
      setLoading(true);
      try {
        const res = await lookupStake(trimmed);
        setEvaluation(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setEvaluation(null);
      } finally {
        setLoading(false);
      }
    },
    [lookupStake]
  );

  // Sync automatic lookup only when a valid external anchorAddress prop is supplied.
  React.useEffect(() => {
    const trimmed = anchorAddress.trim();
    if (!trimmed) return;
    if (!StrKey.isValidEd25519PublicKey(trimmed) && !StrKey.isValidContract(trimmed)) return;
    let cancelled = false;
    lookupStake(trimmed)
      .then((res) => {
        if (!cancelled) {
          setEvaluation(res);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [anchorAddress, lookupStake]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runLookup(queryInput);
  };

  return (
    <section
      aria-label="Anchor collateral status"
      data-testid="anchor-stake-badge"
      className={`rounded-2xl border border-border bg-card/80 p-4 space-y-3 text-xs ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-foreground uppercase tracking-wider text-[11px]">
          Anchor Collateral
        </span>

        {loading ? (
          <span
            role="status"
            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground"
          >
            Checking stake…
          </span>
        ) : evaluation ? (
          <span
            data-testid="anchor-stake-pill"
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${PILL_STYLES[evaluation.status]}`}
          >
            {evaluation.status === "active" ? (
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            ) : evaluation.status === "cooldown-elapsed" ? (
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{PILL_LABELS[evaluation.status]}</span>
          </span>
        ) : (
          <span className="inline-flex items-center rounded-full border border-border bg-muted/60 px-2.5 py-0.5 text-[11px] text-muted-foreground">
            Not checked
          </span>
        )}
      </div>

      {evaluation && (
        <div className="rounded-xl border border-border bg-input/40 px-3 py-2 font-mono text-[11px] flex flex-wrap items-center justify-between gap-2">
          <span className="text-foreground">
            {evaluation.isBonded
              ? `Staked: ${formatStakeBaseUnits(evaluation.amount)} tokens`
              : "No active on-chain collateral found"}
          </span>
          {evaluation.status === "active" && (
            <span className="text-muted-foreground">
              {formatCooldownRemaining(evaluation.cooldownRemainingSecs)}
            </span>
          )}
        </div>
      )}

      {allowLookup && (
        <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2">
          <label htmlFor={inputId} className="sr-only">
            Anchor Stellar address
          </label>
          <input
            id={inputId}
            type="text"
            placeholder="Anchor address (G... or C...)"
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
            aria-invalid={Boolean(error)}
            className="flex-1 rounded-xl border border-border bg-input px-3 py-2 font-mono text-[11px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          />
          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-border bg-muted/60 px-3 py-2 text-xs font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Check Stake</span>
          </button>
        </form>
      )}

      {error && (
        <p role="alert" className="text-[11px] text-red-500">
          {error}
        </p>
      )}
    </section>
  );
}

export default AnchorStakeBadge;
