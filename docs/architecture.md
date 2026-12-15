# SorobanAnchor Gate Architecture

## System Overview

SorobanAnchor Gate provides a smart-contract-backed milestone escrow, streaming payment, and anchor off-ramp gate on the Stellar network.

```mermaid
flowchart TD
    User["User / Depositor"] --> FE["Web Dashboard (apps/web)"]
    FE --> SDK["Contract Client SDK (packages/contract-client)"]
    FE --> Wallet["Freighter Extension (Browser Wallet)"]
    SDK --> RPC["RPCQuorumClient (Primary and Secondary Soroban RPC)"]
    Wallet --> FE
    FE --> RPC
    RPC --> Contract["EscrowGate Soroban Contract (contracts/src/lib.rs)"]

    subgraph Relay["Go Relay Daemon (services/relay)"]
        Sub["EventSubscriber (internal/listener)"]
        Store["DurableFileStore and OutboxStore (internal/store)"]
        Pipeline["Pipeline Worker Pool (internal/pipeline)"]
        OutboxWorker["OutboxWorker (internal/worker)"]
        Keeper["Keeper Loop (internal/keeper)"]
        WSHub["WebSocket Hub (internal/ws)"]
        Anchor["Anchor Registry and SEP Clients (internal/anchor)"]
    end

    Contract -->|getEvents| RPC
    RPC --> Sub
    Sub --> Store
    Store --> Pipeline
    Store --> OutboxWorker
    Pipeline --> Anchor
    OutboxWorker --> Anchor
    Pipeline --> WSHub
    WSHub -->|"subscribe:escrow:ID"| FE
    Keeper -->|query expired observed events| Store
    Keeper -->|claim_refund tx| RPC
```

---

## Component Responsibilities

1. **Web Dashboard (`apps/web`)**: Next.js 16 client application providing wallet connection, local banking profile hashing, simulation modals, transaction submission/polling, and real-time escrow state synchronization via `useEscrowSocket` (`apps/web/src/hooks/useEscrowSocket.ts`) subscribed to `subscribe:escrow:<id>` channels.
2. **Contract Client SDK (`packages/contract-client`)**: TypeScript SDK exposing `EscrowGateClient` (`buildInitTx`, `buildCreateEscrowTx`, `buildReleaseToAnchorTx`, `buildRefundTx`, `buildResolveDisputeTx`, `buildSetTokenWhitelistTx`, `buildIsTokenWhitelistedTx`, `buildGetEscrowTx`, `watchEscrow`), exact unit conversions (`toStroops`, `fromStroops`), client-side SHA-256 profile commitments (`hashBankingProfileHex`), fee simulation (`simulateCreateEscrow`), offline XDR assembly/submission (`buildUnsignedXDR`, `submitSignedXDR`), SEP-38 quote discovery (`getAnchorExchangeQuote`), TTL inspection (`inspectEscrowTTL`), typed error parsing (`parseContractError`), and wallet adapters (`FreighterAdapter`, `XBullAdapter`, `AlbedoAdapter`, `MockWalletAdapter`).
3. **Freighter Extension**: Non-custodial browser signer (`@stellar/freighter-api`) invoked through `FreighterAdapter` so user secret keys never enter `apps/web` or `packages/contract-client`.
4. **Dual-RPC Quorum (`services/relay/internal/rpc/rpc_quorum.go`)**: `RPCQuorumClient` multiplexes `getLatestLedger` and `getEvents` JSON-RPC calls across primary and secondary Soroban RPC endpoints and triggers `Failover()` when the primary fails or ledger lag exceeds 5 ledgers. *(Note: `cmd/relay/main.go` currently wires single-RPC `SOROBAN_RPC_URL` to `EventSubscriber`; `RPCQuorumClient` is implemented in `internal/rpc`.)*
5. **`EscrowGate` Soroban Contract (`contracts/src/lib.rs`)**: Rust Soroban smart contract exporting 72 `pub fn` entrypoints covering core escrow lifecycle, split disbursements (`release_split`), recurring streams (`create_stream`, `stream_withdraw`, `terminate_stream`), mutual settlements, HTLC hashlocks, secondary beneficiary fallback routing, multi-admin governance, clawback sync, rate oracle & volume limits, KYC oracle attestation, swap routes, and anchor collateral staking.
6. **Event Subscriber & Pipeline Worker Pool (`services/relay/internal/listener`, `services/relay/internal/pipeline`)**: `EventSubscriber` polls `getEvents` with exponential backoff and missed-ledger backfill (`ReconnectStateMachine`), decoding `disbursed` tuples (`profile_hash`, `payout_amount` as `*big.Int`). `Pipeline` partitions events across `NumWorkers` (default 8, buffer 256) using FNV-1a `hash(escrow_id) % NumWorkers` so events for the same escrow execute sequentially without cross-escrow blocking.
7. **Durable Store & Transactional Outbox (`services/relay/internal/store`, `services/relay/internal/worker`)**: `DurableFileStore` / `MemoryStore` persist idempotent event states (`observed` → `processing` → `completed` / `failed`) and the monotonic ledger cursor. `PostgresOutboxStore` (or `MemoryOutboxStore`) atomically records `processed_ledgers`, `outbox_events`, and `relay_cursor`; `OutboxWorker` drains pending events with PostgreSQL session advisory locks (`AdvisoryLockID = 737475`, `MaxRetries = 5`).
8. **Autonomous Keeper (`services/relay/internal/keeper/keeper.go`)**: `Keeper` ticks every `cycleInterval` (default 30s, `maxSubmissionsPerCycle` default 5) to query `StateObserved` escrows past `UnlockTime`, construct `claim_refund` transactions, sign via `Signer`, and submit to Soroban RPC.
9. **WebSocket Hub (`services/relay/internal/ws/hub.go`, `client.go`)**: `Hub` manages client connections and `subscribe:escrow:<id>` channel subscriptions, broadcasting JSON `EscrowUpdate` payloads via `BroadcastEscrowUpdate` with newline frame coalescing and ping/pong heartbeats (`pingPeriod = 54s`, `pongWait = 60s`).

---

## Escrow Creation & Event Sync Sequence

```mermaid
sequenceDiagram
    autonumber
    actor User as User / Depositor
    participant FE as Web Dashboard (apps/web)
    participant SDK as Contract Client SDK (packages/contract-client)
    participant Wallet as Freighter Extension
    participant RPC as Stellar Soroban RPC
    participant Contract as EscrowGate Contract (Soroban)
    participant Relay as Go Relay Daemon (services/relay)
    participant Store as DurableFileStore / OutboxStore

    User->>FE: Enter beneficiary, amount, & bank routing info
    FE->>SDK: hashBankingProfileHex & toStroops
    SDK-->>FE: Return 32-byte profile_hash & ScVal invocation args
    FE->>RPC: simulateTransaction (via simulateCreateEscrow)
    RPC-->>FE: Return resource fee estimate, footprint & auth
    FE->>FE: prepareTransaction / assembleTransaction
    FE->>Wallet: signTransaction(preparedEnvelopeXdr)
    Wallet-->>FE: Return signed Transaction Envelope XDR
    FE->>RPC: sendTransaction(signedEnvelopeXdr)
    RPC-->>FE: Return txHash & initial status
    loop Authoritative Confirmation Polling
        FE->>RPC: getTransaction(txHash)
        RPC-->>FE: Return status (PENDING / SUCCESS / FAILED)
    end
    RPC->>Contract: Execute create_escrow()
    Contract-->>Contract: Emit "created" Soroban event

    Note over Contract,Relay: Later: release_to_anchor() emits "disbursed"
    loop Event Listener Polling
        Relay->>RPC: getEvents(startLedger, contractId, topic="disbursed")
        RPC-->>Relay: Return contract events
        Relay->>Store: RecordObserved & ClaimForProcessing (state = processing)
        alt Event New & Claimed
            Relay->>Store: InsertLedgerEventsAtomic (OutboxStore)
            Relay->>Relay: Process disbursement & notify anchor / ws.Hub
            Relay->>Store: MarkCompleted & advance monotonic cursor
        else Duplicate or Already Completed
            Relay->>Store: Skip duplicate event
        end
    end
```
