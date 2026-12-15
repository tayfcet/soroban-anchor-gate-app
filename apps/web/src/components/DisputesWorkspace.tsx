"use client";

import React, { useReducer, useCallback } from "react";
import {
  getAddress,
  getNetworkDetails,
  isConnected,
  requestAccess,
  signTransaction,
} from "@stellar/freighter-api";
import { StrKey, Transaction, rpc } from "@stellar/stellar-sdk";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FileText,
  Link,
  RefreshCw,
  Scale,
  Wallet,
} from "lucide-react";
import { getAppConfig } from "@/lib/config";
import {
  buildInitialTransaction,
  buildResolveDisputeContractCall,
  buildStellarExpertTxUrl,
  extractSignedTxXdr,
  pollTransactionConfirmation,
  submitSignedTransaction,
  verifyWalletNetwork,
} from "@/lib/transaction";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  DisputeSlider,
  computeSplit,
  disputeReducer,
  formatBps,
  initialDisputeState,
  validateSplit,
  type DisputeState,
} from "@/components/DisputeSlider";
import { EvidenceUpload, toDisputeEvidence } from "@/components/EvidenceUpload";
import {
  SimulationModal,
  runPreflightSimulation,
  type SimulationModalState,
} from "@/components/SimulationModal";

export interface DisputesWalletDeps {
  isConnected?: typeof isConnected;
  getAddress?: typeof getAddress;
  requestAccess?: typeof requestAccess;
  getNetworkDetails?: () => Promise<{ network?: string; networkPassphrase?: string }>;
  signTransaction?: typeof signTransaction;
  createServer?: (rpcUrl: string) => rpc.Server;
}

export interface DisputesWorkspaceProps {
  walletDeps?: DisputesWalletDeps;
}

export function DisputesWorkspace({ walletDeps }: DisputesWorkspaceProps) {
  const config = getAppConfig();
  const [arbiterAddress, setArbiterAddress] = React.useState("");
  const [state, dispatch] = useReducer(disputeReducer, initialDisputeState());
  const [formError, setFormError] = React.useState<string | null>(null);
  const [simModal, setSimModal] = React.useState<{
    open: boolean;
    state: SimulationModalState;
    preparedTx: Transaction | null;
    server: rpc.Server | null;
  }>({
    open: false,
    state: { phase: "simulating" },
    preparedTx: null,
    server: null,
  });

  React.useEffect(() => {
    const checkConnected = walletDeps?.isConnected ?? isConnected;
    const readAddress = walletDeps?.getAddress ?? getAddress;
    checkConnected()
      .then((res) => {
        const active =
          typeof res === "boolean"
            ? res
            : Boolean(res && typeof res === "object" && res.isConnected);
        return active ? readAddress() : null;
      })
      .then((res) => {
        if (res?.address) {
          setArbiterAddress((prev) => prev || res.address);
        }
      })
      .catch(() => undefined);
  }, [walletDeps]);

  const { payerPct, beneficiaryPct } = computeSplit(state.payerBps);
  const splitValid = validateSplit(state.payerBps, state.beneficiaryBps).valid;

  const handleConnect = useCallback(async () => {
    setFormError(null);
    try {
      const reqAccess = walletDeps?.requestAccess ?? requestAccess;
      const readAddress = walletDeps?.getAddress ?? getAddress;
      await reqAccess();
      const addr = (await readAddress()).address;
      if (addr) {
        setArbiterAddress(addr);
      }
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : String(err));
    }
  }, [walletDeps]);

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setFormError(null);

      if (!arbiterAddress || !StrKey.isValidEd25519PublicKey(arbiterAddress.trim())) {
        const msg = "A valid arbiter Stellar public key (G...) is required.";
        setFormError(msg);
        dispatch({ type: "submitFailure", error: msg });
        return;
      }

      if (!splitValid) {
        const msg = "Settlement split must sum to 100%.";
        setFormError(msg);
        dispatch({ type: "submitFailure", error: msg });
        return;
      }

      const escrowIdBigInt = BigInt(state.escrowId || "0");
      if (escrowIdBigInt <= 0n) {
        const msg = "Escrow ID must be a positive integer.";
        setFormError(msg);
        dispatch({ type: "submitFailure", error: msg });
        return;
      }

      const cleanArbiter = arbiterAddress.trim();

      try {
        const readNetwork = walletDeps?.getNetworkDetails ?? getNetworkDetails;
        verifyWalletNetwork(await readNetwork(), config.networkPassphrase);

        const operation = buildResolveDisputeContractCall(
          config.contractId,
          escrowIdBigInt,
          cleanArbiter,
          state.payerBps,
          state.beneficiaryBps
        );

        const server = walletDeps?.createServer
          ? walletDeps.createServer(config.rpcUrl)
          : new rpc.Server(config.rpcUrl, {
              allowHttp: config.rpcUrl.startsWith("http://"),
            });

        setSimModal({
          open: true,
          state: { phase: "simulating" },
          preparedTx: null,
          server,
        });

        const initialTx = await buildInitialTransaction(
          server,
          cleanArbiter,
          operation,
          config.networkPassphrase
        );
        const simResult = await runPreflightSimulation(server, initialTx);

        if (!simResult.ok) {
          setSimModal({
            open: true,
            state: { phase: "reverted", error: simResult.error },
            preparedTx: null,
            server,
          });
          setFormError(simResult.error.explanation);
          dispatch({ type: "submitFailure", error: simResult.error.explanation });
          return;
        }

        setSimModal({
          open: true,
          state: { phase: "ready", summary: simResult.summary },
          preparedTx: simResult.preparedTx,
          server,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        setSimModal((prev) => ({ ...prev, open: false }));
        setFormError(msg);
        dispatch({ type: "submitFailure", error: msg });
      }
    },
    [
      arbiterAddress,
      splitValid,
      state.escrowId,
      state.payerBps,
      state.beneficiaryBps,
      config.contractId,
      config.networkPassphrase,
      config.rpcUrl,
      walletDeps,
    ]
  );

  const handleConfirmSignature = useCallback(async () => {
    if (!simModal.preparedTx || !simModal.server) {
      return;
    }
    const { preparedTx, server } = simModal;
    setSimModal((prev) => ({ ...prev, open: false }));
    dispatch({ type: "submitRequest" });

    try {
      const signer = walletDeps?.signTransaction ?? signTransaction;
      const signed = await signer(preparedTx.toXDR(), {
        networkPassphrase: config.networkPassphrase,
      });
      const signedTxXdr = extractSignedTxXdr(signed);
      const txHash = await submitSignedTransaction(
        server,
        signedTxXdr,
        config.networkPassphrase
      );
      const confirmed = await pollTransactionConfirmation(server, txHash);
      dispatch({ type: "submitSuccess", txHash: confirmed.hash });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setFormError(msg);
      dispatch({ type: "submitFailure", error: msg });
    }
  }, [simModal, walletDeps, config.networkPassphrase]);

  const handleCancelSimulation = useCallback(() => {
    setSimModal((prev) => ({ ...prev, open: false }));
  }, []);

  const handleReset = useCallback(() => {
    dispatch({ type: "reset" });
    setFormError(null);
    setSimModal({
      open: false,
      state: { phase: "simulating" },
      preparedTx: null,
      server: null,
    });
  }, []);

  const expertUrl =
    state.status === "success" && state.txHash
      ? buildStellarExpertTxUrl(state.txHash, config.networkPassphrase)
      : null;

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <div className="p-2 rounded-lg bg-destructive/10 text-destructive border border-destructive/20">
                <Scale className="w-5 h-5" aria-hidden="true" />
              </div>
              <div>
                <h1 className="text-lg font-semibold leading-none tracking-tight text-foreground">
                  Arbiter Dispute Resolution
                </h1>
                <CardDescription>
                  Review contested escrow evidence and execute a proportional settlement split.
                </CardDescription>
              </div>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={handleConnect}>
              <Wallet className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
              Connect Freighter
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-4 md:grid-cols-3">
            <div className="space-y-1">
              <span className="text-xs font-mono text-muted-foreground uppercase">Escrow ID</span>
              <span className="text-sm font-mono text-foreground block">{state.escrowId}</span>
            </div>
            <div className="space-y-1">
              <span className="text-xs font-mono text-muted-foreground uppercase">Payer split</span>
              <span className="text-sm font-mono text-foreground block">{payerPct.toFixed(2)}%</span>
            </div>
            <div className="space-y-1">
              <span className="text-xs font-mono text-muted-foreground uppercase">Beneficiary split</span>
              <span className="text-sm font-mono text-foreground block">{beneficiaryPct.toFixed(2)}%</span>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1">
              <span className="text-xs font-mono text-muted-foreground uppercase">Payer</span>
              <span className="text-sm font-mono text-foreground truncate block">
                {state.payer.slice(0, 6)}...{state.payer.slice(-4)}
              </span>
              <div className="mt-1 p-2 rounded border border-border bg-input/50 text-xs text-foreground">
                {state.payerClaim}
              </div>
            </div>
            <div className="space-y-1">
              <span className="text-xs font-mono text-muted-foreground uppercase">Beneficiary</span>
              <span className="text-sm font-mono text-foreground truncate block">
                {state.beneficiary.slice(0, 6)}...{state.beneficiary.slice(-4)}
              </span>
              <div className="mt-1 p-2 rounded border border-border bg-input/50 text-xs text-foreground">
                {state.beneficiaryClaim}
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <span className="text-xs font-mono text-muted-foreground uppercase">Evidence</span>
            <div className="space-y-1">
              {state.evidence.map((item, i) => (
                <a
                  key={i}
                  href={item.url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`${item.description} (opens in new tab)`}
                  className="flex items-center gap-2 px-3 py-2 rounded border border-border bg-input text-xs text-primary hover:bg-primary/50 transition"
                >
                  <FileText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{item.description}</span>
                  <span className="ml-auto text-[10px] text-muted-foreground font-mono">{item.url}</span>
                  <Link className="w-3 h-3 ml-1 shrink-0 opacity-50" aria-hidden="true" />
                </a>
              ))}
            </div>
            <div className="pt-2">
              <EvidenceUpload
                onUploadSuccess={(metadata) => {
                  dispatch({
                    type: "addEvidence",
                    evidence: toDisputeEvidence(metadata),
                  });
                }}
              />
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="arbiter-address" className="text-xs font-mono text-muted-foreground uppercase">
              Arbiter Stellar Address
            </label>
            <Input
              id="arbiter-address"
              type="text"
              placeholder="G..."
              value={arbiterAddress}
              onChange={(e) => setArbiterAddress(e.target.value)}
              aria-invalid={Boolean(formError)}
              aria-describedby={formError ? "dispute-form-error" : undefined}
              className="font-mono text-xs"
            />
          </div>

          <DisputeSlider payerBps={state.payerBps} onChange={(v) => dispatch({ type: "setRatio", payerBps: v })} />

          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>Submit resolution</span>
              <span>{formatBps(state.payerBps)} / {formatBps(state.beneficiaryBps)}</span>
            </div>
            {formError && (
              <div
                id="dispute-form-error"
                role="alert"
                aria-live="assertive"
                className="p-3 rounded border border-destructive/20 bg-destructive/10 text-destructive text-xs flex items-start gap-2"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                {formError}
              </div>
            )}
            <Button
              type="submit"
              disabled={state.status === "submitting" || !splitValid}
              className="w-full"
            >
              {state.status === "submitting" ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 mr-2 animate-spin" aria-hidden="true" />
                  Submitting resolution...
                </>
              ) : (
                <>
                  <Scale className="w-4 h-4 mr-2" aria-hidden="true" />
                  Execute Settlement
                </>
              )}
            </Button>
          </form>

          <div className="flex flex-wrap items-center gap-2" role="status" aria-live="polite">
            <span
              className={`text-xs font-semibold border rounded-full px-2 py-0.5 ${
                state.status === "success"
                  ? "bg-primary/10 text-primary border-primary/20"
                  : state.status === "error"
                  ? "bg-destructive/10 text-destructive border-destructive/20"
                  : state.status === "submitting"
                  ? "bg-primary/10 text-primary border-primary/20 animate-pulse"
                  : "bg-muted border-border text-muted-foreground"
              }`}
            >
              {state.status}
              {state.status === "success" && state.txHash && (
                <span className="ml-2 text-[10px] text-primary font-mono">{state.txHash}</span>
              )}
            </span>
            {state.status === "success" && (
              <CheckCircle2 className="w-3 h-3 text-primary" aria-hidden="true" />
            )}
            {expertUrl && (
              <a
                href={expertUrl}
                target="_blank"
                rel="noreferrer"
                data-testid="disputes-stellar-expert-link"
                className="inline-flex items-center gap-1 text-xs font-mono text-primary underline"
              >
                View on Stellar Expert
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </a>
            )}
            {state.status === "error" && (
              <AlertTriangle className="w-3 h-3 text-destructive" aria-hidden="true" />
            )}
            <Button type="button" variant="outline" size="sm" onClick={handleReset} disabled={state.status === "submitting"}>
              Reset
            </Button>
          </div>
        </CardContent>
      </Card>

      <SimulationModal
        open={simModal.open}
        state={simModal.state}
        actionLabel={`resolve_dispute for Escrow #${state.escrowId} (${formatBps(state.payerBps)} / ${formatBps(state.beneficiaryBps)})`}
        onConfirm={handleConfirmSignature}
        onCancel={handleCancelSimulation}
      />
    </>
  );
}

export type { DisputeState };
export default DisputesWorkspace;
