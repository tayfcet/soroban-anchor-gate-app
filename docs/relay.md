# Go Relay Daemon Architecture & Operator Runbook

## Overview

The Go Relay service (`services/relay`) monitors the Soroban blockchain for smart contract events emitted by the `SorobanAnchor Gate` (`EscrowGate`) contract and bridges off-chain anchor banking infrastructure.

## Key Features

1. **RPC Event Poller** (`internal/listener/subscriber.go`): Queries `getEvents` on Soroban RPC at regular intervals (4s default `pollInterval`, exponential backoff reconnect state machine).
2. **Typed Event Decoder**: Decodes `disbursed` events, extracting `escrow_id`, `payout_amount` (`math/big.Int` across the full `i128` numeric domain), `profile_hash_hex`, and `contract_id`.
3. **Durable File Store & Idempotency** (`internal/store/idempotency.go`): Thread-safe durable JSON store (`DurableFileStore`) and `MemoryStore` persisting event states (`observed` → `processing` → `completed` / `failed`) and the monotonic ledger cursor.
4. **Transactional Outbox & Advisory Locking** (`internal/store/outbox.go`, `internal/worker/outbox_worker.go`): PostgreSQL (`PostgresOutboxStore`) or in-memory (`MemoryOutboxStore`) outbox processed with `pg_try_advisory_lock`.
5. **Dual-RPC Quorum Client** (`internal/rpc/rpc_quorum.go`): Primary/secondary Soroban RPC health probe and failover (`RPCQuorumClient`).
6. **Autonomous Keeper** (`internal/keeper/keeper.go`): Periodic loop querying expired `StateObserved` escrows and submitting `claim_refund` transactions (`Keeper`).
7. **Concurrent Event Pipeline & WebSocket Hub** (`internal/pipeline/pipeline.go`, `internal/ws/hub.go`): FNV-1a sharded worker pool by `escrow_id` and per-escrow WebSocket pub/sub updates.
8. **Multi-Tenant Anchor Registry & SEP-38 Quote Cache** (`internal/anchor/registry.go`, `internal/cache/`): Tenant-isolated SEP-10/SEP-24/SEP-38 clients and Redis/in-memory quote cache.
9. **Observability & Chaos Resilience** (`internal/telemetry/`, `internal/chaos_test.go`): Prometheus `/metrics`, OpenTelemetry OTLP trace export, and chaos fault-injection suite.

---

## Configuration Reference

### Environment Variables Read by the Daemon (`cmd/relay/main.go`, `internal/api/server.go`, `internal/signer/signer.go`)

| Variable | Required | Default | Source | Description |
|---|---|---|---|---|
| `SOROBAN_CONTRACT_ID` | No | `CBIHLECKLMXYK6FPHSGGVYF6AHNFRHR3T5EIFIS3PFQDFKDQWNR25PHT` | `cmd/relay/main.go` | Deployed Soroban `EscrowGate` contract ID |
| `SOROBAN_RPC_URL` | No | `https://soroban-testnet.stellar.org` | `cmd/relay/main.go` | Soroban RPC endpoint URL used by `EventSubscriber` and `/status` |
| `PORT` | No | `8080` | `cmd/relay/main.go` | HTTP listen port for `/health`, `/status`, `/events`, `/escrows/`, `/admin/pause`, `/metrics`, `/openapi.json` |
| `START_LEDGER` | No | `0` | `cmd/relay/main.go` | Starting ledger cursor (`uint32`). When cursor `<= 1`, `EventSubscriber.PollEvents` initializes from live `getLatestLedger` |
| `STORE_PATH` | No | `data/relay_store.json` | `cmd/relay/main.go` | Path for `DurableFileStore` JSON persistence; set `:memory:` for `MemoryStore` |
| `DATABASE_URL` | No | `""` | `cmd/relay/main.go` | PostgreSQL DSN. Enables `PostgresOutboxStore` and runs pending migrations on boot (also required by `relay migrate`) |
| `OUTBOX_BATCH_SIZE` | No | `10` | `cmd/relay/main.go` | Maximum pending outbox events fetched per `OutboxWorker` poll cycle |
| `ADMIN_API_KEY` | No | `""` | `internal/api/server.go` | Shared secret enabling `POST /admin/pause`; when empty, `/admin/pause` fails closed (`401`) |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | No | `""` | `cmd/relay/main.go` | Optional OTLP/HTTP trace collector endpoint (for example `http://localhost:4318`) |
| `RELAY_VERSION` | No | `""` | `cmd/relay/main.go` | OpenTelemetry `service.version` resource attribute |
| `RELAY_ENVIRONMENT` | No | `""` | `cmd/relay/main.go` | OpenTelemetry `deployment.environment` resource attribute |
| `ANCHOR_DOMAIN` | No | `""` | `cmd/relay/main.go` | Enables SEP-10 client initialization and `stellar.toml` discovery (`/.well-known/stellar.toml`) |
| `ANCHOR_AUTH_ENDPOINT` | No | `""` | `cmd/relay/main.go` | Explicit SEP-10 `WEB_AUTH_ENDPOINT` (overrides `stellar.toml` lookup when set) |
| `ANCHOR_SIGNING_KEY` | No | `""` | `cmd/relay/main.go` | Anchor's public Stellar `SIGNING_KEY` (`G...`) for SEP-10 challenge validation |
| `RELAY_SIGNER_KEY` | No | `""` (ephemeral fallback in `main.go`) | `cmd/relay/main.go`, `internal/signer/signer.go` | Hex-encoded Ed25519 private key/seed (`EnvVarName` default in `signer.NewKeyManager`). Never commit real keys |
| `RELAY_CLIENT_ACCOUNT` | No | `GCHIAK3LLDWJ5N4Z4TH6GHCH2LQX5SUL2WEU42I324CFXGDUWXMNNSDZ` | `cmd/relay/main.go` | Stellar `G...` client account used for SEP-10 authentication |

### Library & CLI Configuration Not Yet Wired to `cmd/relay/main.go` Flags/Env

The following components are implemented in `services/relay/internal/` and `services/relay/cmd/cli/`, and are configured programmatically (or via CLI flags) rather than `os.Getenv` in `cmd/relay/main.go`:

- **Dual-RPC Quorum (`PRIMARY_RPC_URL`, `SECONDARY_RPC_URL`)**: `internal/rpc/rpc_quorum.go` defines `NewRPCQuorumClient(primaryURL, secondaryURL string, logger *slog.Logger)`. `cmd/relay/main.go` currently reads only `SOROBAN_RPC_URL`; callers embedding `RPCQuorumClient` supply `PRIMARY_RPC_URL` and `SECONDARY_RPC_URL` via constructor arguments.
- **Keeper Interval & Bounty**: `internal/keeper/keeper.go` defines `NewKeeper(rpcURL, contractID, eventStore, signer, options...)` with functional options `WithCycleInterval(d time.Duration)` (default `30 * time.Second`) and `WithMaxSubmissionsPerCycle(n int)` (default `5`). There are no keeper env vars or CLI flags in `main.go`. On-chain keeper bounty percentage is stored on the `EscrowGate` contract via `set_keeper_bounty_bps(caller, bounty_bps)` (`0..=1000` bps, default `0`, read via `get_keeper_bounty_bps`).
- **Multi-Tenant Anchor Registry & Redis Quote Cache**: `anchor.LoadRegistryConfig(path)` (`internal/anchor/registry.go`) and `cache.NewRedisStore(...)` (`internal/cache/redis.go`) accept file paths / Redis seed nodes (`ANCHOR_REGISTRY_FILE` and `REDIS_ADDRS` conceptually in deployment wrappers).
- **Daemon Subcommands (`cmd/relay/main.go`)**:
  - `relay migrate up` / `relay migrate down` / `relay migrate version` (requires `DATABASE_URL`)
  - `relay healthcheck` (probes `http://127.0.0.1:${PORT:-8080}/health` with 3s timeout)
- **Reconciliation CLI Flags (`cmd/cli/report.go`)**:
  - `relay-cli report --date=YYYY-MM-DD [--format=csv|json] [--input=PATH] [--output=PATH] [--tolerance=0.005]`

---

## Dual-RPC Quorum Failover (`internal/rpc/rpc_quorum.go`)

`RPCQuorumClient` multiplexes JSON-RPC 2.0 `getLatestLedger` and `getEvents` requests across `primaryURL` and `secondaryURL` using a 10-second HTTP client timeout (`currentURL` initializes to `primaryURL`).

### `Failover(ctx)` Decision Rules

1. **Primary health probe**: Calls `doGetLatestLedger(primaryURL, ctx)`. If the request fails (HTTP, JSON, or JSON-RPC error), logs `"Primary RPC failed, failing over to secondary"`, sets `currentURL = secondaryURL`, and returns `secondaryURL`.
2. **Secondary health probe**: Calls `doGetLatestLedger(secondaryURL, ctx)`. If it fails, logs `"Secondary RPC failed, keeping primary"` and returns the existing `currentURL`.
3. **Ledger height comparison**: Computes `diff = int(primaryLedger) - int(secondaryLedger)` and logs `"RPC quorum probe"`:
   - `diff > 5` (secondary is more than 5 ledgers behind primary): Logs `"Secondary RPC lagging behind primary"` (`threshold: 5`) and sets `currentURL = secondaryURL` (matches the current implementation branch in `rpc_quorum.go:203-205`).
   - `0 < diff <= 5`: Logs `"Secondary caught up, failing over to primary"` and sets `currentURL = primaryURL`.
   - `diff <= 0` (secondary is at or ahead of primary): Logs `"Secondary is ahead, using secondary"` and sets `currentURL = secondaryURL`.

> **Operator Note**: Because `diff > 5` in the current `Failover()` implementation assigns `currentURL = q.secondaryURL` rather than `q.primaryURL`, monitor `rpc_errors_total` and `"Secondary RPC lagging behind primary"` warnings carefully when operating dual RPC endpoints until an explicit primary-pin guard is added.

---

## Autonomous Keeper Runbook (`internal/keeper/keeper.go`)

The `Keeper` routine monitors observed escrows past their `unlock_timestamp` and submits `claim_refund` invocations to earn the on-chain keeper bounty (`get_keeper_bounty_bps`, up to 1,000 bps / 10%).

### Execution Loop

1. `Keeper.Start(ctx)` ticks every `cycleInterval` (default `30s`, configurable via `WithCycleInterval`).
2. `Keeper.Cycle(ctx)`:
   - Opens an OpenTelemetry span `keeper.cycle`.
   - Scans `eventStore.ListAll()` for entries in `store.StateObserved` whose `UnlockTime < now` (`queryExpiredEscrows`).
   - Processes at most `maxSubmissionsPerCycle` (default `5`, configurable via `WithMaxSubmissionsPerCycle`) per cycle.
   - For each eligible escrow, `claimRefund` fetches `getLatestLedger`, builds `claim_refund` XDR, signs via `Signer.Sign`, posts to `<rpcURL>/transactions`, and calls `eventStore.ClaimForProcessing(escrow.EventID)`.
3. **Telemetry**:
   - Increments `rpc_errors_total{method="keeper_cycle_failure"}` if querying expired escrows fails.
   - Increments `rpc_errors_total{method="keeper_claim_refund_failure"}` on individual submission errors.
   - Increments `escrow_events_total{status="claim_refund_success"}` on submission success.

> **Wiring Note**: `cmd/relay/main.go` does not yet start `Keeper` automatically, and `decodeEventPayload` / `buildClaimRefundTransaction` in `internal/keeper/keeper.go` contain placeholder scaffolding. Verify on-chain `get_keeper_bounty_bps` and test end-to-end against Stellar Testnet before enabling an automated keeper runner.

---

## HTTP API & `curl` Runbook (`internal/api/server.go`, `cmd/relay/main.go`)

Default base URL: `http://localhost:8080` (override listen port with `PORT`).

| Method & Path | Auth | Handler | Description |
|---|---|---|---|
| `GET /health`, `GET /healthz` | None | `handleHealth` | Returns `HealthResponse` (`status`, `contract_id`, `current_cursor`, `uptime_seconds`, `timestamp`) |
| `GET /status` | None | `handleStatus` | Returns `StatusResponse` (`status`, `contract_id`, `rpc_url`, `current_cursor`, `uptime`, `total_events`, `paused`) |
| `GET /events` | None | `handleEvents` | Returns `{ "count": N, "events": [...] }` from `relayStore.ListAll()` |
| `GET /escrows/{id}` | None | `handleEscrowByID` | Returns `EscrowResponse` for `{id}` (`NewServer` seeds escrow `"1"`; `/escrows/` with empty ID returns `400`) |
| `POST /admin/pause` | `ADMIN_API_KEY` | `handleAdminPause` | Pauses or resumes relay ingestion (`{ "paused": true\|false }`; fails closed with `401` if `ADMIN_API_KEY` unset) |
| `GET /metrics` | None | `metrics.Handler()` | Prometheus text exposition metrics |
| `GET /openapi.json`, `GET /swagger.json` | None | `handleOpenAPISpec` | Embedded OpenAPI 3.0.3 JSON specification |

### Sample `curl` Verification Commands

```bash
# 1. Health & readiness probe
curl -fsS http://localhost:8080/health | jq .

# 2. Relay sync cursor, RPC URL, event count, and pause state
curl -fsS http://localhost:8080/status | jq .

# 3. Query a specific escrow by ID (note: trailing /escrows/ without an ID returns HTTP 400)
curl -fsS http://localhost:8080/escrows/1 | jq .

# 4. List all tracked idempotency events
curl -fsS http://localhost:8080/events | jq .

# 5. Pause and resume relay ingestion (requires ADMIN_API_KEY set on the daemon)
curl -fsS -X POST http://localhost:8080/admin/pause \
  -H "Authorization: Bearer <YOUR_ADMIN_API_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"paused":true}' | jq .

curl -fsS -X POST http://localhost:8080/admin/pause \
  -H "X-API-Key: <YOUR_ADMIN_API_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"paused":false}' | jq .

# 6. Scrape Prometheus metrics
curl -fsS http://localhost:8080/metrics | head -n 40
```

---

## Prometheus Metrics (`internal/telemetry/metrics.go`)

The relay exposes a dedicated `prometheus.Registry` at `GET /metrics` containing standard Go/process collectors plus five custom metrics:

| Metric Name | Type | Labels | Description |
|---|---|---|---|
| `escrow_events_total` | Counter | `status` | Total Soroban escrow events processed by outcome (for example `received`, `completed`, `failed`, `claim_refund_success`) |
| `rpc_errors_total` | Counter | `method` | Total Soroban RPC or Horizon failures by method (for example `getEvents`, `getLatestLedger`, `keeper_cycle_failure`, `keeper_claim_refund_failure`) |
| `anchor_requests_total` | Counter | `anchor`, `operation`, `status` | Total anchor HTTP requests issued by anchor domain, SEP operation (`sep38_*`, `sep24_*`), and outcome (`success`/`error`) |
| `ledger_processing_duration_seconds` | Histogram | `result` | Processing latency per ledger event window (`success`/`error`); buckets `0.001`s to `10`s |
| `anchor_payout_latency_seconds` | Histogram | `anchor` | Latency from SEP-24 `started_at` to payout completion; buckets `1`s to `3600`s |

---

## WebSocket Hub & Topic Subscriptions (`internal/ws/hub.go`, `internal/ws/client.go`)

`ws.Hub` provides real-time per-escrow state push updates over WebSockets (`gorilla/websocket`, `ReadBufferSize: 1024`, `WriteBufferSize: 1024`, `CheckOrigin` permits all origins).

- **Endpoint Path**: The frontend client (`apps/web/src/hooks/useEscrowSocket.ts`, configurable via `NEXT_PUBLIC_RELAY_WS_URL`) defaults to `ws://localhost:8080/ws`. Note that `cmd/relay/main.go` currently mounts `/metrics` and `apiServer.Handler()`; mount `ws.Hub` on `/ws` when wiring real-time push into the daemon entrypoint.
- **Channel / Topic Naming**: `Hub.BroadcastEscrowUpdate(escrowID, update)` broadcasts to channel `subscribe:escrow:<id>`.
- **Client Subscription Protocol** (`maxMessageSize = 512` bytes):
  - **JSON format** (`ws.ClientMessage`):
    - Subscribe: `{"action":"subscribe","channel":"subscribe:escrow:123"}`
    - Unsubscribe: `{"action":"unsubscribe","channel":"subscribe:escrow:123"}`
  - **Plain-text format** (`client.go:70-76`):
    - Subscribe: `subscribe:escrow:123`
    - Unsubscribe: `unsubscribe:escrow:123`
- **Server Broadcast Payload (`ws.EscrowUpdate`)**:
  ```json
  {
    "escrow_id": "123",
    "event_id": "0005036360-0000000001",
    "status": "disbursed",
    "payout_amount": "100000000",
    "profile_hash_hex": "e0a9e37d...",
    "timestamp": "2026-11-15T12:00:00Z"
  }
  ```
- **Delivery & Heartbeat Behavior**:
  - `writePump` drains queued messages into a single newline-delimited (`\n`) WebSocket text frame (`writeWait = 10s`).
  - Keepalive pings run every `pingPeriod = 54s` (`(pongWait * 9) / 10` where `pongWait = 60s`).
  - Each client send channel buffers 64 messages; if full, `Hub.Run` logs `"Dropping slow WebSocket client"` and unregisters the client.

---

## Dead-Letter Queue (DLQ) Inspection & Replay Procedures

Failures are dead-lettered in two places depending on whether the failure occurred during transactional outbox execution or downstream webhook delivery:

### 1. Transactional Outbox Dead-Lettered Rows (`internal/store/outbox.go`, `internal/worker/outbox_worker.go`)

When `DATABASE_URL` is configured, `OutboxWorker` polls `outbox_events` every `500ms` (`BatchSize = OUTBOX_BATCH_SIZE`, default `10`, `AdvisoryLockID = 737475`, `MaxRetries = 5`). On each handler error, `MarkEventFailed` increments `retry_count` and sets `status = 'failed'` once `retry_count + 1 >= max_retries`. `FetchPendingBatch` selects only `WHERE status IN ('pending', 'failed') AND retry_count < max_retries`, so exhausted rows stay parked until operator intervention.

**Step-by-step replay procedure**:

1. **Inspect dead-lettered outbox events**:
   ```sql
   SELECT id, event_id, event_type, status, retry_count, max_retries, last_error, updated_at
   FROM outbox_events
   WHERE status = 'failed' AND retry_count >= max_retries
   ORDER BY updated_at ASC;
   ```
2. **Verify anchor payout status before replaying** (critical to prevent double fiat payout):
   - Query the anchor transaction status via SEP-24 `GET /transaction` (or anchor reconciliation portal) using the `event_id` / `escrow_id` from `payload`.
   - Cross-check settled exports using `relay-cli report --date=YYYY-MM-DD --format=json` (`cmd/cli/report.go`).
3. **If the anchor already paid out**, mark the outbox row completed instead of replaying:
   ```sql
   UPDATE outbox_events
   SET status = 'completed', processed_at = NOW(), updated_at = NOW(), last_error = NULL
   WHERE event_id = '<EVENT_ID>';
   ```
4. **If the anchor never executed the payout** and the root cause (for example expired SEP-10 key or anchor outage) is resolved, reset the row so `OutboxWorker` picks it up on the next 500ms poll:
   ```sql
   UPDATE outbox_events
   SET status = 'pending', retry_count = 0, last_error = NULL, updated_at = NOW()
   WHERE event_id = '<EVENT_ID>'
     AND status = 'failed'
     AND retry_count >= max_retries;
   ```

### 2. Webhook Dispatcher DLQ (`internal/webhook/webhook.go`)

`webhook.Dispatcher` signs outbound POST payloads with `X-Soroban-Signature: sha256=<hmac_hex>` and retries with `ExponentialBackoff` (`DefaultBaseDelay = 1m`, `DefaultMaxDelay = 16m`, `DefaultMaxAttempts = 6`, `DefaultDeadline = 1h`). After 6 attempts fail, the delivery is recorded as `StatusDeadLetter` (`"dead_lettered"`) and appended to the dispatcher's dead-letter slice (and passed to any `OnDeadLetter` callback):

1. Inspect queued entries via `dispatcher.DeadLetter()` (each `DeadLetterEntry` contains `Record.EventID`, `Record.SubscriberID`, `Record.Attempts`, `Record.LastError`, `Payload`, and `FailedAt`) or persisted logs from `OnDeadLetter`.
2. Confirm the subscriber endpoint is reachable and verify its registered `Subscriber.Secret`.
3. Replay the parsed `webhook.Event` payload via `dispatcher.Deliver(ctx, event)` (or target only the failed subscriber to avoid re-notifying subscribers that already succeeded).

### 3. Single-Replica `DurableFileStore` Recovery (`internal/store/idempotency.go`)

When running without PostgreSQL (`STORE_PATH` JSON file, default `data/relay_store.json`), inspect failed records via `GET /events`. Before editing `data/relay_store.json`, stop the relay daemon cleanly (`SIGTERM`) so `Close()` flushes state, back up the JSON file, verify with the anchor that the escrow was not already paid, and either correct the record state or rely on a verified backup before restarting.

---

## Multi-Tenant Anchor Registry

`internal/anchor/registry.go` replaces the single-anchor environment model with an `anchors` map. Each entry declares its own domain and credentials:

```json
{
  "anchors": {
    "anclap": {
      "domain": "anclap.com",
      "home_domain": "anclap.com",
      "web_auth_endpoint": "https://anclap.com/auth",
      "transfer_server": "https://anclap.com/sep24",
      "quote_server": "https://anclap.com/sep38",
      "signing_key": "GANCLAPSIGNINGKEY...",
      "auth_key": "<ANCHOR_TENANT_A_TOKEN>",
      "client_account": "GCHIAK3LLDWJ5N4Z4TH6GHCH2LQX5SUL2WEU42I324CFXGDUWXMNNSDZ",
      "network_passphrase": "Test SDF Network ; September 2015",
      "rate_limit": { "rps": 8, "burst": 16 }
    },
    "moneygram": {
      "domain": "moneygram.com",
      "quote_server": "https://moneygram.com/sep38",
      "auth_key": "<ANCHOR_TENANT_B_TOKEN>"
    }
  }
}
```

Load and validate it with `anchor.LoadRegistryConfig(path)` followed by `anchor.NewRegistry(cfg)`.

### Routing

Operations are routed by the escrow's target anchor domain (`EscrowTarget{ EscrowID, AnchorDomain }`), never by a daemon-wide default:

* `Registry.Route(target)` → the `Anchor` tenant bundle.
* `Registry.QuoteClientFor(target)` → that tenant's SEP-38 client.
* `Registry.InteractiveClientFor(target)` → that tenant's SEP-24 client.
* `Registry.Resolve(domain)` → normalization-aware lookup (`HTTPS://Anclap.com/sep38?x=1`, `anclap.com:443` and `anclap.com` are equivalent).

An unknown domain returns `ErrAnchorNotRegistered`; a disabled entry returns `ErrAnchorDisabled`. Neither falls back to another tenant.

### Credential Isolation Guarantees

* Every `Anchor` builds its own SEP-10/SEP-24/SEP-38 clients, each closing over that anchor's own token provider. A JWT minted for anchor A is never attached to a request sent to anchor B.
* Bearer credentials are resolved per request from that anchor's `auth_key` (or its SEP-10 token cache).
* `RegistryConfig` rejects duplicate domains after normalization, so two configuration entries can never compete for the same route.
* `Anchor.Config()` and `Registry.Anchors()` return redacted copies (`auth_key` / `signing_key` removed) so diagnostics cannot leak secrets.
* `auth_key` and `signing_key` values containing whitespace or control characters are rejected, preventing header injection.

---

## SEP-38 Quote Cache

`internal/cache/` provides a cache-aside layer for anchor quote lookups, which sit on the hot path of every escrow release.

* **Key scheme**: `anchor:quote:<id>`.
* **Backends**: `cache.RedisStore` (RESP over TCP, connection pooling, MOVED/ASK redirection, optional AUTH/SELECT/TLS) and `cache.MemoryStore` (single-process and tests).
* **TTL**: derived from the quote's own `expires_at`, capped by `MaxTTL` (default 5 minutes) and floored by `MinTTL` (default 1 second). Quotes already inside `MinTTL` of expiry are invalidated instead of cached, so an expired rate can never authorize a release.
* **Invalidation**: expired or unparseable entries are deleted on read (self-healing); `QuoteCache.Invalidate(id)` removes a quote explicitly.
* **Stampede protection**: `QuoteCache.GetOrLoad` collapses concurrent misses for the same quote ID into one anchor request.
* **Failure policy**: anchor errors are never cached; cache errors surface to the caller so the relay can fall back to the anchor.

Latency comparison (run locally; numbers depend on your anchor and network):

```bash
cd services/relay
go test ./internal/cache -run '^$' -bench 'BenchmarkQuoteLookup' -benchmem
```

`BenchmarkQuoteLookupCacheHit` measures the cached path and `BenchmarkQuoteLookupAnchorRoundTrip` models a 250µs anchor round trip, so the `ns/op` ratio of the two benchmarks is the latency improvement for repeated lookups of the same quote.

---

## Chaos Engineering & Recovery Time Objectives (RTO)

`internal/chaos_test.go` drives the real listener, idempotency store, transactional outbox and outbox worker against fault-injecting fakes.

### Fault Matrix

| Fault | Injection | Expected relay behaviour |
|---|---|---|
| RPC network latency | 500ms delay on every third RPC call | Cursor does not advance until a response is accepted; no event is skipped |
| RPC 503 storm | Seeded 35% of RPC calls return HTTP 503 with a JSON-RPC error | Exponential backoff reconnects, then backfills from the persisted cursor |
| Corrupted event stream | Truncated ScVal `value.xdr` payloads interleaved with valid events | Decoder skips the bad event, logs at debug level, and keeps ingesting |
| Anchor outage | Seeded 25% of payout submissions return HTTP 503 | Outbox retries with a stable idempotency key; anchor settles exactly once |
| Duplicate delivery | Overlapping pages after reconnect | Idempotency store claims each event once; each event is emitted exactly once |

### Durability Contract Asserted by the Suite

1. **No dropped events** — every disbursed event reaches a `completed` outbox state, even when RPC calls fail mid-stream.
2. **No double disbursement** — every payout settles exactly once; retries reuse the Soroban event ID as the idempotency key, and the fake anchor records zero duplicate settlements.
3. **Recovery** — after faults stop, the listener returns to `CONNECTED` and the pipeline drains.

### Recovery Time Objectives

| Scenario | RTO | Notes |
|---|---|---|
| Transient RPC 503 / network delay | ≤ 30s from the last injected fault to the last settled payout | Backoff starts at 10ms in tests (1s in production) and is capped at 80ms (60s in production) |
| Corrupted event stream | ≤ 30s | A bad event is skipped in the same poll cycle as its neighbours |
| Anchor payout outage | ≤ 30s after the anchor recovers | Outbox retries every poll interval (500ms in production, `MaxRetries` = 5) |
| Daemon restart | Resume from the persisted ledger cursor; no re-scan of already-processed ledgers | `DurableFileStore` + `processed_ledgers` |

The suite fails if the observed recovery exceeds `chaosRTOObjective` (30s), if any event is emitted more than once, or if any payout settles more than once.

Run it with:

```bash
cd services/relay
go test -race -run 'TestChaos' -v ./internal
```

The chaos tests are skipped under `go test -short` because the injected 500ms latency dominates the runtime.

---

## Testing

```bash
cd services/relay
go vet ./...
go test -v -race ./...
```
