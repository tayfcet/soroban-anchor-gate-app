"use client";

import React from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, FlaskConical, RefreshCw, ShieldCheck } from "lucide-react";
import { EscrowTimeline } from "@/components/EscrowTimeline";
import { CountdownTimer } from "@/components/CountdownTimer";
import { PaymentQR } from "@/components/PaymentQR";
import { ReceiptPDF } from "@/components/ReceiptPDF";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  formatTokenBaseUnits,
  resolveDemoEscrowFallback,
  type EscrowDetailSource,
} from "@/lib/escrowDetail";
import { mapOnChainStatusToTimeline, type OnChainEscrowRecord } from "@/lib/transaction";

function sourceBadgeMeta(source: EscrowDetailSource): {
  label: string;
  classes: string;
} {
  if (source === "live") {
    return {
      label: "Live On-Chain State",
      classes: "border-primary/30 bg-primary/10 text-primary",
    };
  }
  if (source === "demo") {
    return {
      label: "Mock / Demo Data",
      classes: "border-amber-500/40 bg-amber-500/10 text-amber-300",
    };
  }
  return {
    label: "Demo Fallback (RPC Offline)",
    classes: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  };
}

export interface EscrowDetailContentProps {
  escrowId: string;
  loading: boolean;
  source: EscrowDetailSource;
  record: OnChainEscrowRecord;
  tokenCode: string;
  error: string | null;
  contractId: string;
  networkPassphrase: string;
  onRetry: () => void;
}

export function EscrowDetailContent({
  escrowId,
  loading,
  source,
  record,
  tokenCode,
  error,
  contractId,
  networkPassphrase,
  onRetry,
}: EscrowDetailContentProps) {
  const badge = sourceBadgeMeta(source);
  const preset = resolveDemoEscrowFallback(escrowId);
  const formattedAmount = formatTokenBaseUnits(record.amount);
  const unlockSec = Number(record.unlockTimestamp);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-primary transition"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          Back to dashboard
        </Link>
        <span
          data-testid="escrow-source-badge"
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${badge.classes}`}
        >
          {source === "live" ? (
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <FlaskConical className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          {badge.label}
        </span>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="escrow-rpc-error"
          className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-2xl border border-destructive/40 bg-destructive/10 p-4 text-xs text-foreground"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-destructive" aria-hidden="true" />
            <div>
              <p className="font-semibold text-destructive">
                Unable to load live on-chain escrow #{escrowId}
              </p>
              <p className="mt-1 text-muted-foreground">{error}</p>
            </div>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={onRetry} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
            Retry RPC
          </Button>
        </div>
      )}

      {loading ? (
        <Card data-testid="escrow-loading-skeleton">
          <CardHeader>
            <Skeleton label={`Loading escrow #${escrowId}`} className="h-6 w-48" />
            <Skeleton className="h-4 w-72 mt-2" />
          </CardHeader>
          <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Skeleton className="h-16 w-full rounded-xl" />
            <Skeleton className="h-16 w-full rounded-xl" />
            <Skeleton className="h-16 w-full rounded-xl" />
            <Skeleton className="h-16 w-full rounded-xl" />
          </CardContent>
        </Card>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Escrow #{escrowId}</CardTitle>
              <CardDescription>
                Non-custodial Soroban milestone escrow record ({record.status}).
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono">
                <div className="rounded-xl border border-border p-3">
                  <dt className="text-muted-foreground uppercase">Escrow ID</dt>
                  <dd data-testid="escrow-record-id">{escrowId}</dd>
                </div>
                <div className="rounded-xl border border-border p-3">
                  <dt className="text-muted-foreground uppercase">Amount</dt>
                  <dd data-testid="escrow-record-amount">
                    {formattedAmount} {tokenCode}
                  </dd>
                </div>
                <div className="rounded-xl border border-border p-3">
                  <dt className="text-muted-foreground uppercase">Payer</dt>
                  <dd className="break-all">{record.payer}</dd>
                </div>
                <div className="rounded-xl border border-border p-3">
                  <dt className="text-muted-foreground uppercase">Beneficiary</dt>
                  <dd className="break-all">{record.beneficiary}</dd>
                </div>
                <div className="rounded-xl border border-border p-3">
                  <dt className="text-muted-foreground uppercase">Token Contract</dt>
                  <dd className="break-all">{record.token}</dd>
                </div>
                <div className="rounded-xl border border-border p-3">
                  <dt className="text-muted-foreground uppercase">Contract</dt>
                  <dd className="break-all">{contractId}</dd>
                </div>
              </dl>
            </CardContent>
          </Card>

          <EscrowTimeline
            status={mapOnChainStatusToTimeline(record.status)}
            escrowId={escrowId}
            relayStatus={record.status === "Disbursed" ? "confirmed" : "pending"}
            txHashes={{ created: preset.txHash }}
          />

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            <CountdownTimer
              expiresAt={unlockSec}
              title="Refund Lock Expiration"
              claimRefundHref="/"
            />
            <section aria-label="Payment QR" className="qr-container">
              <PaymentQR
                destination={record.beneficiary}
                amount={formattedAmount}
                assetCode={tokenCode}
                assetIssuer={tokenCode === "XLM" ? undefined : record.payer}
                memoHashHex={record.profileHashHex || undefined}
                networkPassphrase={networkPassphrase}
                message={`Fund escrow ${escrowId}`}
                className="qr-code"
              />
            </section>
          </div>

          <section aria-label="Settlement receipt">
            <ReceiptPDF
              transaction={{
                transactionHash: preset.txHash,
                timestamp:
                  unlockSec > 0
                    ? unlockSec * 1000
                    : Number(preset.unlockTimestamp) * 1000,
                payer: record.payer,
                beneficiary: record.beneficiary,
                anchorId: preset.anchorId,
                amount: formattedAmount,
                token: tokenCode,
                escrowId,
                network: networkPassphrase.includes("Test") ? "Stellar Testnet" : "Stellar Network",
              }}
            />
          </section>
        </>
      )}
    </div>
  );
}

export default EscrowDetailContent;
