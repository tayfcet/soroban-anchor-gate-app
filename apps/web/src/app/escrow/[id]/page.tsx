"use client";

import React, { useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, FileText, QrCode } from "lucide-react";
import { SorobanAnchorLogo } from "@/components/Logo";
import { DesktopNav, MobileNav } from "@/components/MobileNav";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { getAppConfig } from "@/lib/config";
import "./print.css";

const PaymentQR = dynamic(() => import("@/components/PaymentQR"), {
  ssr: false,
  loading: () => (
    <div
      role="status"
      aria-busy="true"
      className="rounded-2xl border border-border bg-card p-4 text-xs text-muted-foreground animate-pulse"
    >
      Loading payment QR...
    </div>
  ),
});

const ReceiptPDF = dynamic(() => import("@/components/ReceiptPDF"), {
  ssr: false,
  loading: () => (
    <div
      role="status"
      aria-busy="true"
      className="rounded-2xl border border-border bg-card p-6 text-xs text-muted-foreground animate-pulse"
    >
      Loading receipt generator...
    </div>
  ),
});

export default function EscrowDetailPage() {
  const params = useParams<{ id?: string | string[] }>();
  const rawId = Array.isArray(params?.id) ? params.id[0] : params?.id;
  const escrowId = rawId ? decodeURIComponent(rawId) : "E-001";
  const config = getAppConfig();

  const [showQr, setShowQr] = useState(false);
  const [showReceipt, setShowReceipt] = useState(false);

  const sampleReceipt = {
    transactionHash:
      "9f2c1b7d4e6a8c0d2f4b6a8c0e2d4f6a8b0c2e4d6f8a0b2c4d6e8f0a2b4c6d8e",
    timestamp: "2026-03-01T08:00:00.000Z",
    payer: "GAAAAA1111111111111111111111111111111111111111111111111111",
    beneficiary: "GBBBBB2222222222222222222222222222222222222222222222222222",
    anchorId: "anchor-sep24-001",
    amount: "1000.0000000",
    token: "XLM",
    escrowId,
    network: "Stellar Testnet",
  };

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      <header className="border-b border-border/80 bg-card/60 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <MobileNav brand={<SorobanAnchorLogo size={32} />} />
            <SorobanAnchorLogo size={36} showSubtitle={false} />
          </div>
          <DesktopNav />
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className="max-w-5xl mx-auto px-4 sm:px-6 py-8 w-full flex-1 space-y-6">
        <div className="flex items-center justify-between gap-4">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-primary transition"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            Back to dashboard
          </Link>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Escrow #{escrowId}</CardTitle>
            <CardDescription>
              Non-custodial Soroban milestone escrow record and lazy-loaded settlement tools.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono">
              <div className="rounded-xl border border-border p-3">
                <dt className="text-muted-foreground uppercase">Escrow ID</dt>
                <dd>{escrowId}</dd>
              </div>
              <div className="rounded-xl border border-border p-3">
                <dt className="text-muted-foreground uppercase">Contract</dt>
                <dd className="break-all">{config.contractId}</dd>
              </div>
            </dl>

            <div className="flex flex-wrap gap-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowQr((v) => !v)}
                aria-expanded={showQr}
              >
                <QrCode className="w-4 h-4 mr-2" aria-hidden="true" />
                {showQr ? "Hide Payment QR" : "Show Payment QR"}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowReceipt((v) => !v)}
                aria-expanded={showReceipt}
              >
                <FileText className="w-4 h-4 mr-2" aria-hidden="true" />
                {showReceipt ? "Hide PDF Receipt" : "Prepare PDF Receipt"}
              </Button>
            </div>
          </CardContent>
        </Card>

        {showQr && (
          <section aria-label="Payment QR" className="qr-container">
            <PaymentQR
              destination={sampleReceipt.beneficiary}
              amount="100"
              assetCode="XLM"
              networkPassphrase={config.networkPassphrase}
              message={`Fund escrow ${escrowId}`}
              className="qr-code"
            />
          </section>
        )}

        {showReceipt && (
          <section aria-label="Settlement receipt">
            <ReceiptPDF transaction={sampleReceipt} />
          </section>
        )}
      </main>
    </div>
  );
}
