"use client";

import React from "react";
import { DesktopNav, MobileNav } from "@/components/MobileNav";
import { SorobanAnchorLogo } from "@/components/Logo";
import { DisputesWorkspace, type DisputeState } from "@/components/DisputesWorkspace";

export default function DisputesPage() {
  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      <header className="border-b border-border/80 bg-card/60 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <MobileNav brand={<SorobanAnchorLogo size={32} />} />
            <SorobanAnchorLogo size={36} showSubtitle={false} />
          </div>
          <DesktopNav />
        </div>
      </header>
      <main id="main-content" tabIndex={-1} className="max-w-4xl mx-auto px-4 sm:px-6 py-8 w-full flex-1">
        <DisputesWorkspace />
      </main>
    </div>
  );
}

export type { DisputeState };
