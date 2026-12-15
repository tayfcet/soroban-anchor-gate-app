"use client";

import React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { SorobanAnchorLogo } from "@/components/Logo";
import { DesktopNav, MobileNav } from "@/components/MobileNav";
import { HtlcSecretRevealModal } from "@/components/HtlcSecretRevealModal";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getAppConfig } from "@/lib/config";
import "./print.css";

// SHA-256("soroban-anchor-demo-secret")
const DEMO_HASHLOCK_HEX =
  "3a7bd3e2360a3d29eea436fcfb7e44c735d117c42d1c1835420b6b9942dd4f1b";

export default function EscrowDetailPage() {
  const params = useParams<{ id?: string | string[] }>();
  const rawId = Array.isArray(params?.id) ? params.id[0] : params?.id;
  const escrowId = rawId ? decodeURIComponent(rawId) : "E-001";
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
              Non-custodial Soroban milestone escrow with hashlock conditional release.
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

        <HtlcSecretRevealModal
          escrowId={escrowId}
          expectedHashlockHex={DEMO_HASHLOCK_HEX}
          contractId={config.contractId}
          rpcUrl={config.rpcUrl}
          networkPassphrase={config.networkPassphrase}
        />
      </main>
    </div>
  );
}
