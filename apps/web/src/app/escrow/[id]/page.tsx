"use client";

import React from "react";
import { useParams } from "next/navigation";
import { SorobanAnchorLogo } from "@/components/Logo";
import { DesktopNav, MobileNav } from "@/components/MobileNav";
import { EscrowDetailContent } from "@/components/EscrowDetailView";
import { getAppConfig } from "@/lib/config";
import { useOnChainEscrowDetail } from "@/lib/escrowDetail";
import "./print.css";

export default function EscrowDetailPage() {
  const params = useParams<{ id?: string | string[] }>();
  const rawId = Array.isArray(params?.id) ? params.id[0] : params?.id;
  const escrowId = rawId ? decodeURIComponent(rawId) : "E-001";
  const config = getAppConfig();

  const detail = useOnChainEscrowDetail(escrowId, {
    contractId: config.contractId,
    rpcUrl: config.rpcUrl,
    networkPassphrase: config.networkPassphrase,
    nativeSacTokenAddress: config.nativeSacTokenAddress,
  });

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

      <main id="main-content" tabIndex={-1} className="max-w-5xl mx-auto px-4 sm:px-6 py-8 w-full flex-1">
        <EscrowDetailContent
          escrowId={escrowId}
          loading={detail.loading}
          source={detail.source}
          record={detail.record}
          tokenCode={detail.tokenCode}
          error={detail.error}
          contractId={config.contractId}
          networkPassphrase={config.networkPassphrase}
          onRetry={detail.retry}
        />
      </main>
    </div>
  );
}
