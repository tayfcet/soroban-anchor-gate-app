"use client";

import React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { SorobanAnchorLogo } from "@/components/Logo";
import { DesktopNav, MobileNav } from "@/components/MobileNav";
import { MutualSettlementPanel } from "@/components/MutualSettlementPanel";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getAppConfig } from "@/lib/config";
import "./print.css";

const DEMO_PAYER = "GCFIOX77D2ZYIUKXPLGVV7XEAVCWK2G5PSE6BEEGHICVPPD26SPRPPVB";
const DEMO_BENEFICIARY = "GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR";

export default function EscrowDetailPage() {
  const params = useParams<{ id?: string | string[] }>();
  const rawId = Array.isArray(params?.id) ? params.id[0] : params?.id;
  const escrowId = rawId ? decodeURIComponent(rawId) : "E-003";
  const config = getAppConfig();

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
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-primary transition"
        >
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          Back to dashboard
        </Link>

        <Card>
          <CardHeader>
            <CardTitle>Escrow #{escrowId}</CardTitle>
            <CardDescription>
              Non-custodial Soroban milestone escrow record and mutual settlement workspace.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono">
            <div className="rounded-xl border border-border p-3">
              <span className="text-muted-foreground uppercase block">Escrow ID</span>
              <span>{escrowId}</span>
            </div>
            <div className="rounded-xl border border-border p-3">
              <span className="text-muted-foreground uppercase block">Contract</span>
              <span className="break-all">{config.contractId}</span>
            </div>
          </CardContent>
        </Card>

        <MutualSettlementPanel
          escrowId={escrowId}
          contractId={config.contractId}
          rpcUrl={config.rpcUrl}
          networkPassphrase={config.networkPassphrase}
          payerAddress={DEMO_PAYER}
          beneficiaryAddress={DEMO_BENEFICIARY}
          isDisputed={true}
        />
      </main>
    </div>
  );
}
