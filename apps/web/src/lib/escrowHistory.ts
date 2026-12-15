export const ESCROW_HISTORY_STORAGE_KEY = "soroban-anchor-recent-escrows";
export const MAX_ESCROW_HISTORY_ITEMS = 25;
export const ESCROW_HISTORY_CHANGE_EVENT = "soroban-anchor-history-change";

export type RecentEscrowAction = "created" | "released" | "refunded" | "disputed";

export interface RecentEscrowEntry {
  id: string;
  txHash: string;
  walletAddress: string;
  action: RecentEscrowAction;
  token?: string;
  amount?: string;
  timestamp: string;
}

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isValidAction(value: unknown): value is RecentEscrowAction {
  return (
    value === "created" ||
    value === "released" ||
    value === "refunded" ||
    value === "disputed"
  );
}

function normalizeEntry(raw: unknown): RecentEscrowEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.id !== "string" ||
    typeof obj.txHash !== "string" ||
    typeof obj.walletAddress !== "string" ||
    !isValidAction(obj.action)
  ) {
    return null;
  }

  const id = obj.id.trim();
  const txHash = obj.txHash.trim();
  const walletAddress = obj.walletAddress.trim();
  if (!id || !txHash || !walletAddress) return null;

  const timestamp =
    typeof obj.timestamp === "string" && obj.timestamp.trim() !== ""
      ? obj.timestamp.trim()
      : new Date(0).toISOString();

  const entry: RecentEscrowEntry = {
    id,
    txHash,
    walletAddress,
    action: obj.action,
    timestamp,
  };

  if (typeof obj.token === "string" && obj.token.trim() !== "") {
    entry.token = obj.token.trim();
  }
  if (typeof obj.amount === "string" && obj.amount.trim() !== "") {
    entry.amount = obj.amount.trim();
  }

  return entry;
}

function notifyHistoryChange(): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    try {
      window.dispatchEvent(new Event(ESCROW_HISTORY_CHANGE_EVENT));
    } catch {
      // Ignore event dispatch failures in restricted environments.
    }
  }
}

function writeHistory(entries: RecentEscrowEntry[], store: StorageLike | null): void {
  if (!store) return;
  try {
    if (entries.length === 0) {
      store.removeItem(ESCROW_HISTORY_STORAGE_KEY);
    } else {
      store.setItem(ESCROW_HISTORY_STORAGE_KEY, JSON.stringify(entries));
    }
  } catch {
    // Ignore storage quota or SecurityError failures.
  }
  notifyHistoryChange();
}

export function loadEscrowHistory(
  storage?: StorageLike | null,
  walletAddress?: string
): RecentEscrowEntry[] {
  const store = resolveStorage(storage);
  if (!store) return [];

  try {
    const raw = store.getItem(ESCROW_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const normalized = parsed
      .map(normalizeEntry)
      .filter((item): item is RecentEscrowEntry => item !== null);

    if (!walletAddress || walletAddress.trim() === "") {
      return normalized;
    }

    const filterAddr = walletAddress.trim();
    return normalized.filter((item) => item.walletAddress === filterAddr);
  } catch {
    return [];
  }
}

export function recordEscrowHistory(
  entry: RecentEscrowEntry,
  storage?: StorageLike | null
): RecentEscrowEntry[] {
  const normalized = normalizeEntry(entry);
  if (!normalized) {
    throw new Error("Invalid escrow history entry: id, txHash, walletAddress, and action are required.");
  }

  const store = resolveStorage(storage);
  const existing = loadEscrowHistory(store);

  const deduped = existing.filter(
    (item) =>
      item.txHash !== normalized.txHash &&
      !(item.id === normalized.id && item.action === normalized.action && item.walletAddress === normalized.walletAddress)
  );

  const next = [normalized, ...deduped].slice(0, MAX_ESCROW_HISTORY_ITEMS);
  writeHistory(next, store);
  return next;
}

export function clearEscrowHistory(
  storage?: StorageLike | null,
  walletAddress?: string
): RecentEscrowEntry[] {
  const store = resolveStorage(storage);
  if (!store) return [];

  if (!walletAddress || walletAddress.trim() === "") {
    writeHistory([], store);
    return [];
  }

  const filterAddr = walletAddress.trim();
  const remaining = loadEscrowHistory(store).filter(
    (item) => item.walletAddress !== filterAddr
  );
  writeHistory(remaining, store);
  return remaining;
}

export function shortenTxHash(hash: string): string {
  const trimmed = hash.trim();
  if (trimmed.length <= 16) return trimmed;
  return `${trimmed.slice(0, 8)}…${trimmed.slice(-6)}`;
}
