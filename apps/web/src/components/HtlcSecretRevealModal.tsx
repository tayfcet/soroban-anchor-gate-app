"use client";

import * as React from "react";
import {
  getAddress,
  getNetworkDetails,
  isConnected,
  requestAccess,
  signTransaction,
} from "@stellar/freighter-api";
import { StrKey, rpc } from "@stellar/stellar-sdk";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  LockOpen,
  ShieldAlert,
  Wallet,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { trapDialogFocus } from "@/lib/a11y";
import {
  buildInitialTransaction,
  buildReleaseWithPreimageCall,
  buildStellarExpertTxUrl,
  extractSignedTxXdr,
  pollTransactionConfirmation,
  simulateAndPrepareTransaction,
  submitSignedTransaction,
  verifyPreimageHashlock,
  verifyWalletNetwork,
  type PreimageEncoding,
} from "@/lib/transaction";

export interface HtlcSecretRevealModalProps {
  escrowId: string;
  expectedHashlockHex: string;
  contractId: string;
  rpcUrl: string;
  networkPassphrase: string;
  defaultOpen?: boolean;
  walletDeps?: {
    getNetworkDetails: typeof getNetworkDetails;
    signTransaction: typeof signTransaction;
    server?: rpc.Server;
  };
}

export function HtlcSecretRevealModal({
  escrowId,
  expectedHashlockHex,
  contractId,
  rpcUrl,
  networkPassphrase,
  defaultOpen = false,
  walletDeps,
}: HtlcSecretRevealModalProps) {
  const [open, setOpen] = React.useState(defaultOpen);
  const [callerAddress, setCallerAddress] = React.useState("");
  const [encoding, setEncoding] = React.useState<PreimageEncoding>("utf8");
  const [preimage, setPreimage] = React.useState("");
  const [computedHashHex, setComputedHashHex] = React.useState<string | null>(null);
  const [hashMatches, setHashMatches] = React.useState(false);
  const [verifyError, setVerifyError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [confirmedTxHash, setConfirmedTxHash] = React.useState<string | null>(null);

  const dialogRef = React.useRef<HTMLDivElement>(null);
  const previousFocusRef = React.useRef<HTMLElement | null>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);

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

  React.useEffect(() => {
    if (!open) {
      previousFocusRef.current?.focus();
      previousFocusRef.current = null;
      return;
    }
    if (
      !previousFocusRef.current &&
      typeof HTMLElement !== "undefined" &&
      document.activeElement instanceof HTMLElement
    ) {
      previousFocusRef.current = document.activeElement;
    }
    inputRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        return;
      }
      trapDialogFocus(dialogRef.current, event);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  React.useEffect(() => {
    let cancelled = false;
    if (!preimage) {
      Promise.resolve().then(() => {
        if (cancelled) return;
        setComputedHashHex(null);
        setHashMatches(false);
        setVerifyError(null);
      });
      return () => {
        cancelled = true;
      };
    }

    verifyPreimageHashlock(preimage, expectedHashlockHex, encoding)
      .then((result) => {
        if (cancelled) return;
        setComputedHashHex(result.computedHashHex);
        setHashMatches(result.matches);
        setVerifyError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setComputedHashHex(null);
        setHashMatches(false);
        setVerifyError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      cancelled = true;
    };
  }, [preimage, expectedHashlockHex, encoding]);

  const numericId = React.useMemo(() => {
    const trimmed = escrowId.trim();
    if (/^\d+$/.test(trimmed)) return BigInt(trimmed);
    const match = /\d+$/.exec(trimmed);
    return match ? BigInt(match[0]) : 1n;
  }, [escrowId]);

  const connectWallet = async () => {
    setSubmitError(null);
    try {
      await requestAccess();
      const addr = (await getAddress()).address;
      if (addr) setCallerAddress(addr);
    } catch (err: unknown) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRelease = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    setConfirmedTxHash(null);

    try {
      const check = await verifyPreimageHashlock(
        preimage,
        expectedHashlockHex,
        encoding
      );
      setComputedHashHex(check.computedHashHex);
      setHashMatches(check.matches);

      if (!check.matches) {
        setSubmitError(
          "Preimage SHA-256 digest does not match the escrow hashlock. Signing was blocked."
        );
        return;
      }

      const caller = callerAddress.trim();
      if (!StrKey.isValidEd25519PublicKey(caller) && !StrKey.isValidContract(caller)) {
        setSubmitError("Connect or enter a valid beneficiary Stellar address (G...).");
        return;
      }

      setBusy(true);
      const readNetwork = walletDeps?.getNetworkDetails ?? getNetworkDetails;
      verifyWalletNetwork(await readNetwork(), networkPassphrase);

      const server =
        walletDeps?.server ??
        new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
      const op = buildReleaseWithPreimageCall(
        contractId,
        numericId,
        preimage,
        encoding
      );
      const tx = await buildInitialTransaction(
        server,
        caller,
        op,
        networkPassphrase
      );
      const { preparedTx } = await simulateAndPrepareTransaction(server, tx);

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
    } catch (err: unknown) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card data-testid="htlc-reveal-card">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="rounded-lg border border-primary/20 bg-primary/10 p-2 text-primary">
              <KeyRound className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <CardTitle>Conditional HTLC Release</CardTitle>
              <CardDescription>
                Reveal the secret preimage matching the SHA-256 hashlock to release escrowed funds.
              </CardDescription>
            </div>
          </div>
          <Button type="button" onClick={() => setOpen(true)} data-testid="open-htlc-modal-btn">
            <LockOpen className="w-4 h-4 mr-2" aria-hidden="true" />
            Reveal Hashlock Secret
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 text-xs font-mono">
        <div className="rounded-xl border border-border p-3">
          <span className="text-muted-foreground uppercase block">Expected Hashlock (SHA-256)</span>
          <span className="break-all text-foreground">{expectedHashlockHex}</span>
        </div>

        {confirmedTxHash && (
          <div
            role="status"
            data-testid="htlc-release-success"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/10 p-3 text-primary"
          >
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
              HTLC released: {confirmedTxHash.slice(0, 12)}...
            </span>
            <a
              href={buildStellarExpertTxUrl(confirmedTxHash, networkPassphrase)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 underline"
            >
              View on Stellar Expert
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
          </div>
        )}
      </CardContent>

      {open && (
        <div
          className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center"
          data-testid="htlc-secret-modal"
        >
          <div
            className="absolute inset-0 bg-background/80 backdrop-blur-sm"
            aria-hidden="true"
            onClick={() => setOpen(false)}
          />
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="htlc-modal-title"
            className="relative w-full max-w-lg rounded-t-2xl border border-border bg-card p-6 shadow-2xl sm:rounded-2xl max-h-[90vh] overflow-y-auto space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="htlc-modal-title" className="text-lg font-semibold text-foreground">
                  Reveal Secret Preimage
                </h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  Preimage SHA-256 verification runs locally before Freighter signature is requested.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close HTLC reveal modal"
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleRelease} className="space-y-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="htlc-caller-address"
                    className="text-xs font-mono text-muted-foreground uppercase"
                  >
                    Beneficiary Wallet
                  </label>
                  <Button type="button" variant="outline" size="sm" onClick={connectWallet}>
                    <Wallet className="w-3 h-3 mr-1" aria-hidden="true" />
                    Connect Freighter
                  </Button>
                </div>
                <Input
                  id="htlc-caller-address"
                  type="text"
                  placeholder="G..."
                  value={callerAddress}
                  onChange={(e) => setCallerAddress(e.target.value)}
                  className="font-mono text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="htlc-preimage-input"
                    className="text-xs font-mono text-muted-foreground uppercase"
                  >
                    Secret Preimage
                  </label>
                  <div className="flex items-center gap-1 text-xs">
                    <Button
                      type="button"
                      size="sm"
                      variant={encoding === "utf8" ? "default" : "outline"}
                      onClick={() => setEncoding("utf8")}
                    >
                      UTF-8
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={encoding === "hex" ? "default" : "outline"}
                      onClick={() => setEncoding("hex")}
                    >
                      Hex
                    </Button>
                  </div>
                </div>
                <Input
                  ref={inputRef}
                  id="htlc-preimage-input"
                  type="text"
                  placeholder={encoding === "hex" ? "e.g. 736563726574" : "Enter secret preimage..."}
                  value={preimage}
                  onChange={(e) => setPreimage(e.target.value)}
                  className="font-mono text-xs"
                />
              </div>

              <div className="rounded-xl border border-border bg-muted/30 p-3 text-xs font-mono space-y-1">
                <div>
                  <span className="text-muted-foreground block">Expected Hashlock:</span>
                  <span className="break-all text-foreground">{expectedHashlockHex.toLowerCase()}</span>
                </div>
                <div>
                  <span className="text-muted-foreground block">Computed SHA-256:</span>
                  <span className="break-all text-foreground">
                    {computedHashHex ?? "Enter preimage to verify"}
                  </span>
                </div>
              </div>

              {verifyError && (
                <div
                  role="alert"
                  data-testid="htlc-verify-error"
                  className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{verifyError}</span>
                </div>
              )}

              {!verifyError && preimage !== "" && !hashMatches && (
                <div
                  role="alert"
                  data-testid="htlc-mismatch-warning"
                  className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
                >
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    Hashlock mismatch: SHA-256 of entered preimage does not match the committed hashlock. Wallet signing is blocked.
                  </span>
                </div>
              )}

              {!verifyError && preimage !== "" && hashMatches && (
                <div
                  role="status"
                  data-testid="htlc-match-confirmed"
                  className="flex items-center gap-2 rounded-xl border border-primary/30 bg-primary/10 p-3 text-xs text-primary"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Preimage matches committed SHA-256 hashlock. Ready to sign.</span>
                </div>
              )}

              {submitError && (
                <div
                  role="alert"
                  data-testid="htlc-submit-error"
                  className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{submitError}</span>
                </div>
              )}

              <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  data-testid="htlc-submit-btn"
                  disabled={busy || !hashMatches || Boolean(verifyError)}
                >
                  {busy ? "Submitting..." : "Verify & Release with Freighter"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </Card>
  );
}

export default HtlcSecretRevealModal;
