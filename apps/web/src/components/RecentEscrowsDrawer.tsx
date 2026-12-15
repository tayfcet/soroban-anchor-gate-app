"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, History, Trash2, ArrowUpRight } from "lucide-react";
import {
  ESCROW_HISTORY_CHANGE_EVENT,
  clearEscrowHistory,
  loadEscrowHistory,
  shortenTxHash,
  type RecentEscrowEntry,
  type StorageLike,
} from "@/lib/escrowHistory";

export interface RecentEscrowsDrawerProps {
  walletAddress?: string;
  /** Optional explicit list (overrides localStorage for tests/previews). */
  entries?: RecentEscrowEntry[];
  /** Optional storage override for deterministic unit testing. */
  storage?: StorageLike | null;
  /** Start expanded (defaults to true). */
  defaultExpanded?: boolean;
  className?: string;
}

function subscribeHistory(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const handler = () => onStoreChange();
  window.addEventListener(ESCROW_HISTORY_CHANGE_EVENT, handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(ESCROW_HISTORY_CHANGE_EVENT, handler);
    window.removeEventListener("storage", handler);
  };
}

const ACTION_BADGE_CLASS: Record<RecentEscrowEntry["action"], string> = {
  created: "bg-primary/15 text-primary border-primary/25",
  released: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/25",
  refunded: "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/25",
  disputed: "bg-destructive/15 text-destructive border-destructive/25",
};

export function RecentEscrowsDrawer({
  walletAddress,
  entries,
  storage,
  defaultExpanded = true,
  className = "",
}: RecentEscrowsDrawerProps) {
  const [expanded, setExpanded] = React.useState(defaultExpanded);
  const [revision, setRevision] = React.useState(0);
  const panelId = React.useId();

  const snapshotVersion = React.useSyncExternalStore(
    subscribeHistory,
    () => {
      if (entries !== undefined) return "override";
      const list = loadEscrowHistory(storage, walletAddress);
      return JSON.stringify(list);
    },
    () => "ssr"
  );

  const items: RecentEscrowEntry[] = React.useMemo(() => {
    if (entries !== undefined) {
      return walletAddress
        ? entries.filter((e) => e.walletAddress === walletAddress.trim())
        : entries;
    }
    if (snapshotVersion === "ssr") return [];
    void revision;
    return loadEscrowHistory(storage, walletAddress);
  }, [entries, snapshotVersion, storage, walletAddress, revision]);

  const handleClear = () => {
    clearEscrowHistory(storage, walletAddress);
    setRevision((r) => r + 1);
  };

  return (
    <section
      aria-label="Recent escrow history"
      data-testid="recent-escrows-drawer"
      className={`rounded-2xl border border-border bg-card shadow-sm ${className}`}
    >
      <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-border/70">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          aria-controls={panelId}
          data-testid="recent-escrows-toggle"
          className="flex flex-1 items-center gap-2 text-left text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-lg py-1"
        >
          {expanded ? (
            <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />
          )}
          <History className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
          <span>Recent Escrows</span>
          <span className="ml-auto rounded-full bg-muted px-2 py-0.5 text-[11px] font-mono text-muted-foreground">
            {items.length}
          </span>
        </button>

        {items.length > 0 && (
          <button
            type="button"
            onClick={handleClear}
            aria-label="Clear recent escrow history"
            data-testid="recent-escrows-clear"
            className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Clear</span>
          </button>
        )}
      </div>

      {expanded && (
        <div id={panelId} className="p-4">
          {items.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {walletAddress
                ? "No escrows recorded in this browser for the connected wallet yet."
                : "No recent escrows recorded in this browser yet."}
            </p>
          ) : (
            <ul className="space-y-2.5" aria-label="Recorded escrows">
              {items.map((item) => (
                <li
                  key={`${item.id}-${item.txHash}`}
                  className="rounded-xl border border-border bg-input/40 p-3 text-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <Link
                      href={`/escrow/${encodeURIComponent(item.id)}`}
                      className="inline-flex items-center gap-1 font-mono font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
                    >
                      <span>Escrow #{item.id}</span>
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase ${ACTION_BADGE_CLASS[item.action]}`}
                    >
                      {item.action}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground font-mono">
                    <span title={item.txHash}>{shortenTxHash(item.txHash)}</span>
                    {item.amount && item.token && (
                      <span>
                        {item.amount} {item.token}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

export default RecentEscrowsDrawer;
