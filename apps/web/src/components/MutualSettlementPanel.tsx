"use client";

import * as React from "react";
import {
  getAddress,
  getNetworkDetails,
  isConnected,
  requestAccess,
  signTransaction,
} from "@stellar/freighter-api";
import { StrKey, Transaction, rpc } from "@stellar/stellar-sdk";
import { AlertTriangle, CheckCircle2, ExternalLink, Handshake, Wallet } from "lucide-react";
import { DisputeSlider, computeSplit, formatBps } from "@/components/DisputeSlider";
import {
  SimulationModal,
  runPreflightSimulation,
  type SimulationModalState,
} from "@/components/SimulationModal";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  buildAcceptSettlementCall,
  buildInitialTransaction,
  buildProposeSettlementCall,
  buildStellarExpertTxUrl,
  extractSignedTxXdr,
  pollTransactionConfirmation,
  submitSignedTransaction,
  validateMutualSettlementBps,
  verifyWalletNetwork,
} from "@/lib/transaction";

export interface PendingSettlementProposal {
  proposer: string;
  payerBps: number;
}

export interface MutualSettlementPanelProps {
  escrowId: string;
  contractId: string;
  rpcUrl: string;
  networkPassphrase: string;
  payerAddress: string;
  beneficiaryAddress: string;
  isDisputed?: boolean;
  initialProposal?: PendingSettlementProposal | null;
  walletDeps?: {
    getNetworkDetails: typeof getNetworkDetails;
    signTransaction: typeof signTransaction;
    server?: rpc.Server;
  };
}

export function canAcceptSettlementProposal(
  proposal: PendingSettlementProposal | null,
  callerAddress: string
): boolean {
  if (!proposal) return false;
  const trimmed = callerAddress.trim();
  if (!StrKey.isValidEd25519PublicKey(trimmed) && !StrKey.isValidContract(trimmed)) {
    return false;
  }
  return trimmed !== proposal.proposer.trim();
}

export function MutualSettlementPanel({
  escrowId,
  contractId,
  rpcUrl,
  networkPassphrase,
  payerAddress,
  beneficiaryAddress,
  isDisputed = true,
  initialProposal = null,
  walletDeps,
}: MutualSettlementPanelProps) {
  const [callerAddress, setCallerAddress] = React.useState("");
  const [payerBps, setPayerBps] = React.useState(
    initialProposal?.payerBps ?? 5000
  );
  const [proposal, setProposal] = React.useState<PendingSettlementProposal | null>(
    initialProposal
  );
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [confirmedTxHash, setConfirmedTxHash] = React.useState<string | null>(null);
  const [simModal, setSimModal] = React.useState<{
    open: boolean;
    actionLabel: string;
    state: SimulationModalState;
    preparedTx: Transaction | null;
    server: rpc.Server | null;
    pendingMode: "propose" | "accept" | null;
    proposedBps: number;
  }>({
    open: false,
    actionLabel: "",
    state: { phase: "simulating" },
    preparedTx: null,
    server: null,
    pendingMode: null,
    proposedBps: 5000,
  });

  React.useEffect(() => {
    isConnected()
      .then((connected) => (connected ? getAddress() : null))
      .then((res) => {
        if (res?.address) {
          setCallerAddress((prev) => prev || res.address);
        }
      })
      .catch(() => undefined);
  }, []);

  const numericId = React.useMemo(() => {
    const trimmed = escrowId.trim();
    if (/^\d+$/.test(trimmed)) return BigInt(trimmed);
    const match = /\d+$/.exec(trimmed);
    return match ? BigInt(match[0]) : 1n;
  }, [escrowId]);

  const splitCheck = validateMutualSettlementBps(payerBps);
  const { payerPct, beneficiaryPct } = computeSplit(payerBps);
  const acceptAllowed = canAcceptSettlementProposal(proposal, callerAddress);
  const isSelfProposal =
    Boolean(proposal) &&
    callerAddress.trim() !== "" &&
    callerAddress.trim() === proposal?.proposer.trim();

  const connectWallet = async () => {
    setError(null);
    try {
      await requestAccess();
      const addr = (await getAddress()).address;
      if (addr) setCallerAddress(addr);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const prepareSettlementTx = async (mode: "propose" | "accept") => {
    setError(null);
    setConfirmedTxHash(null);

    if (!isDisputed) {
      setError("Mutual settlement is only available when an escrow is disputed.");
      return;
    }

    const caller = callerAddress.trim();
    if (!StrKey.isValidEd25519PublicKey(caller) && !StrKey.isValidContract(caller)) {
      setError("Enter or connect a valid Stellar party address (G... or C...).");
      return;
    }

    if (mode === "propose" && !splitCheck.valid) {
      setError(splitCheck.error ?? "Invalid settlement basis points.");
      return;
    }

    if (mode === "accept" && !acceptAllowed) {
      setError("Only the counterparty can accept a pending mutual settlement proposal.");
      return;
    }

    const actionLabel =
      mode === "propose"
        ? `propose_settlement_by (${formatBps(payerBps)} payer / ${formatBps(splitCheck.beneficiaryBps)} beneficiary)`
        : "accept_settlement_by";

    setSimModal({
      open: true,
      actionLabel,
      state: { phase: "simulating" },
      preparedTx: null,
      server: null,
      pendingMode: mode,
      proposedBps: payerBps,
    });

    try {
      const readNetwork = walletDeps?.getNetworkDetails ?? getNetworkDetails;
      verifyWalletNetwork(await readNetwork(), networkPassphrase);

      const server =
        walletDeps?.server ??
        new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
      const op =
        mode === "propose"
          ? buildProposeSettlementCall(contractId, numericId, caller, payerBps)
          : buildAcceptSettlementCall(contractId, numericId, caller);

      const tx = await buildInitialTransaction(
        server,
        caller,
        op,
        networkPassphrase
      );
      const simResult = await runPreflightSimulation(server, tx);
      if (!simResult.ok) {
        setSimModal((prev) => ({
          ...prev,
          state: { phase: "reverted", error: simResult.error },
          preparedTx: null,
          server,
        }));
        return;
      }

      setSimModal((prev) => ({
        ...prev,
        state: { phase: "ready", summary: simResult.summary },
        preparedTx: simResult.preparedTx,
        server,
      }));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setSimModal((prev) => ({
        ...prev,
        open: false,
      }));
      setError(msg);
    }
  };

  const confirmAndSubmit = async () => {
    if (!simModal.preparedTx || !simModal.server || !simModal.pendingMode) return;
    const { preparedTx, server, pendingMode, proposedBps } = simModal;
    setSimModal((prev) => ({ ...prev, open: false }));
    setBusy(true);
    setError(null);

    try {
      const signer = walletDeps?.signTransaction ?? signTransaction;
      const signed = await signer(preparedTx.toXDR(), { networkPassphrase });
      const signedXdr = extractSignedTxXdr(signed);
      const txHash = await submitSignedTransaction(
        server,
        signedXdr,
        networkPassphrase
      );
      const confirmed = await pollTransactionConfirmation(server, txHash);
      setConfirmedTxHash(confirmed.hash);

      if (pendingMode === "propose") {
        setProposal({ proposer: callerAddress.trim(), payerBps: proposedBps });
      } else {
        setProposal(null);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card data-testid="mutual-settlement-panel">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="rounded-lg border border-primary/20 bg-primary/10 p-2 text-primary">
              <Handshake className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <CardTitle>Mutual Dispute Settlement</CardTitle>
              <CardDescription>
                Propose or accept an agreed split directly between payer and beneficiary.
              </CardDescription>
            </div>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={connectWallet}>
            <Wallet className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
            Use Connected Wallet
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono">
          <div className="rounded-xl border border-border p-3">
            <span className="text-muted-foreground uppercase block">Payer</span>
            <span className="break-all text-foreground">{payerAddress}</span>
          </div>
          <div className="rounded-xl border border-border p-3">
            <span className="text-muted-foreground uppercase block">Beneficiary</span>
            <span className="break-all text-foreground">{beneficiaryAddress}</span>
          </div>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="mutual-settlement-caller"
            className="text-xs font-mono text-muted-foreground uppercase"
          >
            Signing Party Address (Payer or Beneficiary)
          </label>
          <Input
            id="mutual-settlement-caller"
            type="text"
            placeholder="G... or C..."
            value={callerAddress}
            onChange={(e) => setCallerAddress(e.target.value)}
            className="font-mono text-xs"
          />
        </div>

        <div className={!isDisputed || busy ? "opacity-60 pointer-events-none" : ""}>
          <DisputeSlider payerBps={payerBps} onChange={setPayerBps} />
        </div>

        <div className="grid grid-cols-2 gap-3 text-xs font-mono rounded-xl border border-border bg-muted/30 p-3">
          <div>
            <span className="text-muted-foreground uppercase block">Payer Share</span>
            <span className="font-semibold text-foreground">{payerPct.toFixed(2)}%</span>
          </div>
          <div>
            <span className="text-muted-foreground uppercase block">Beneficiary Share</span>
            <span className="font-semibold text-foreground">{beneficiaryPct.toFixed(2)}%</span>
          </div>
        </div>

        {proposal && (
          <div
            data-testid="pending-settlement-proposal"
            className="rounded-xl border border-primary/30 bg-primary/5 p-4 text-xs space-y-1"
          >
            <p className="font-semibold text-primary">Active Settlement Proposal</p>
            <p className="font-mono text-foreground break-all">
              Proposer: {proposal.proposer}
            </p>
            <p className="font-mono text-muted-foreground">
              Proposed Split: {formatBps(proposal.payerBps)} Payer /{" "}
              {formatBps(10_000 - proposal.payerBps)} Beneficiary
            </p>
            {isSelfProposal && (
              <p className="text-amber-400">
                Waiting for the counterparty to accept this proposal.
              </p>
            )}
          </div>
        )}

        {error && (
          <div
            role="alert"
            data-testid="mutual-settlement-error"
            className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {confirmedTxHash && (
          <div
            role="status"
            data-testid="mutual-settlement-success"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/10 p-3 text-xs text-primary"
          >
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
              Settlement submitted: {confirmedTxHash.slice(0, 12)}...
            </span>
            <a
              href={buildStellarExpertTxUrl(confirmedTxHash, networkPassphrase)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 underline font-mono"
            >
              View on Stellar Expert
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
          </div>
        )}

        <div className="flex flex-wrap gap-3">
          <Button
            type="button"
            disabled={!isDisputed || busy || !splitCheck.valid}
            onClick={() => prepareSettlementTx("propose")}
          >
            Propose Mutual Settlement
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!isDisputed || busy || !acceptAllowed}
            onClick={() => prepareSettlementTx("accept")}
          >
            Accept Pending Settlement
          </Button>
        </div>
      </CardContent>

      <SimulationModal
        open={simModal.open}
        state={simModal.state}
        actionLabel={simModal.actionLabel}
        onConfirm={confirmAndSubmit}
        onCancel={() => setSimModal((prev) => ({ ...prev, open: false }))}
      />
    </Card>
  );
}

export default MutualSettlementPanel;
