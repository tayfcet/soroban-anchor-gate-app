# Smart Contract Parity Specification

This document details the complete function, parameter, authorization, return type, event, and state parity between the authoritative Soroban `EscrowGate` smart contract in [`contracts/src/lib.rs`](../contracts/src/lib.rs) (72 exported `pub fn` entrypoints) and this application repository's layers (`apps/web`, `packages/contract-client`, `services/relay`).

> **SDK Mapping Scope**: [`packages/contract-client/src/index.ts`](../packages/contract-client/src/index.ts) exposes typed argument builders (`build*Tx`) for 8 contract methods and typed `EscrowGateClient.buildOperation` overloads for 12 methods (`init`, `create_escrow`, `release_to_anchor`, `refund`, `resolve_dispute`, `set_token_whitelist`, `is_token_whitelisted`, `get_escrow`, `get_counter`, `get_admin`, `get_treasury`, `get_fee_bps`). All other contract methods marked **"Not in `index.ts`"** below do not yet have dedicated wrappers in `packages/contract-client/src/index.ts` and must be invoked via raw `client.contract.call("<method>", ...)` or `buildUnsignedXDR` (`packages/contract-client/src/batch.ts`).

---

## 1. Public Contract Functions & Signatures

### 1.1 Core Escrow Lifecycle & Initialization

| Function | Contract Arguments | Authorization (`require_auth`) | Return Type | TypeScript SDK Mapping (`packages/contract-client/src/index.ts`) |
|---|---|---|---|---|
| `init` | `admin: Address`, `treasury: Address`, `fee_bps: u32` | `admin.require_auth()` | `Result<(), EscrowError>` | `buildInitTx(admin, treasury, feeBps)` & `buildOperation("init", ...)` |
| `create_escrow` | `payer: Address`, `beneficiary: Address`, `token: Address`, `amount: i128`, `profile_hash: BytesN<32>`, `lock_duration: u64` | `payer.require_auth()` | `Result<u64, EscrowError>` | `buildCreateEscrowTx({ payer, beneficiary, token, amount, profileHashHex, lockDurationSeconds })` & `buildOperation("create_escrow", ...)` (plus `simulateCreateEscrow` in `simulation.ts`) |
| `create_escrow_with_params` | `params: EscrowInitParams` | `params.payer.require_auth()` (via `create_escrow`) | `Result<u64, EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `cancel_escrow` | `escrow_id: u64`, `payer: Address` | `payer.require_auth()` (`payer == record.payer`) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `release_to_anchor` | `escrow_id: u64`, `caller: Address`, `anchor_disbursement_address: Address` | `caller.require_auth()` (`record.payer` or admin) | `Result<(), EscrowError>` | `buildReleaseToAnchorTx({ escrowId, caller, anchorDisbursementAddress })` & `buildOperation("release_to_anchor", ...)` |
| `release_split` | `escrow_id: u64`, `caller: Address`, `commitments: Vec<DisbursementCommitment>` | `caller.require_auth()` (`record.payer` or admin) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `claim_refund` | `escrow_id: u64`, `caller: Address` | `caller.require_auth()` (any caller after `unlock_timestamp`; non-payer earns `keeper_bounty_bps`) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `refund` | `escrow_id: u64` | `record.payer.require_auth()` (via `claim_refund`) | `Result<(), EscrowError>` | `buildRefundTx(escrowId)` & `buildOperation("refund", ...)` |

### 1.2 Recurring Payment Streams

| Function | Contract Arguments | Authorization (`require_auth`) | Return Type | TypeScript SDK Mapping (`packages/contract-client/src/index.ts`) |
|---|---|---|---|---|
| `create_stream` | `payer: Address`, `beneficiary: Address`, `token: Address`, `rate_per_second: i128`, `duration: u64` | `payer.require_auth()` | `Result<u64, EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `stream_withdraw` | `stream_id: u64` | `stream.beneficiary.require_auth()` | `Result<i128, EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `terminate_stream` | `stream_id: u64`, `payer: Address` | `payer.require_auth()` (`payer == stream.payer`) | `Result<i128, EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |

### 1.3 Mutual Settlement & Disputes

| Function | Contract Arguments | Authorization (`require_auth`) | Return Type | TypeScript SDK Mapping (`packages/contract-client/src/index.ts`) |
|---|---|---|---|---|
| `resolve_dispute` | `escrow_id: u64`, `caller: Address`, `payer_bps: u32`, `beneficiary_bps: u32` | `caller.require_auth()` (admin only) | `Result<(), EscrowError>` | `buildResolveDisputeTx({ escrowId, caller, payerBps, beneficiaryBps })` & `buildOperation("resolve_dispute", ...)` |
| `propose_settlement` | `escrow_id: u64`, `payer_bps: u32` | `record.payer.require_auth()` (via `propose_settlement_by`) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `propose_settlement_by` | `escrow_id: u64`, `caller: Address`, `payer_bps: u32` | `caller.require_auth()` (`record.payer` or `record.beneficiary`) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `accept_settlement` | `escrow_id: u64` | Counterparty `require_auth()` (via `accept_settlement_by`) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `accept_settlement_by` | `escrow_id: u64`, `caller: Address` | `caller.require_auth()` (counterparty to `proposal.proposer`) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |

### 1.4 HTLC Hashlocks

| Function | Contract Arguments | Authorization (`require_auth`) | Return Type | TypeScript SDK Mapping (`packages/contract-client/src/index.ts`) |
|---|---|---|---|---|
| `set_hashlock` | `escrow_id: u64`, `caller: Address`, `hashlock: BytesN<32>` | `caller.require_auth()` (`record.payer` or admin) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `release_with_preimage` | `escrow_id: u64`, `preimage: Bytes` | None (permissionless if `sha256(preimage) == hashlock` before `unlock_timestamp`) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |

### 1.5 Secondary Beneficiary & Fallback Routing

| Function | Contract Arguments | Authorization (`require_auth`) | Return Type | TypeScript SDK Mapping (`packages/contract-client/src/index.ts`) |
|---|---|---|---|---|
| `set_secondary_beneficiary` | `escrow_id: u64`, `caller: Address`, `secondary_beneficiary: Address` | `caller.require_auth()` (`record.payer` or admin) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `redirect_disbursement` | `escrow_id: u64`, `caller: Address` | `caller.require_auth()` (`record.payer` or admin) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `release_fallback` | `escrow_id: u64`, `caller: Address` | `caller.require_auth()` (alias for `redirect_disbursement`, `record.payer` or admin) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |

### 1.6 Multi-Admin, Governance, Keeper Bounty & Upgrades

| Function | Contract Arguments | Authorization (`require_auth`) | Return Type | TypeScript SDK Mapping (`packages/contract-client/src/index.ts`) |
|---|---|---|---|---|
| `add_admin` | `caller: Address`, `new_admin: Address` | `caller.require_auth()` (admin only) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `remove_admin` | `caller: Address`, `admin_to_remove: Address` | `caller.require_auth()` (admin only; cannot remove last admin) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `propose_token_whitelist` | `caller: Address`, `token: Address`, `whitelisted: bool` | `caller.require_auth()` (admin only) | `Result<u64, EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `confirm_token_whitelist` | `caller: Address`, `proposal_id: u64` | `caller.require_auth()` (admin only; `caller != proposal.proposer`) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `set_keeper_bounty_bps` | `caller: Address`, `bounty_bps: u32` | `caller.require_auth()` (admin only; `0..=1000`) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `upgrade` | `caller: Address`, `new_wasm_hash: BytesN<32>` | `caller.require_auth()` (admin only) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `migrate` | `caller: Address`, `target_version: u32` | `caller.require_auth()` (admin only; `target_version > current_version`) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |

### 1.7 Token Whitelist & Clawback Compatibility

| Function | Contract Arguments | Authorization (`require_auth`) | Return Type | TypeScript SDK Mapping (`packages/contract-client/src/index.ts`) |
|---|---|---|---|---|
| `set_token_whitelist` | `caller: Address`, `token: Address`, `whitelisted: bool` | `caller.require_auth()` (admin only) | `Result<(), EscrowError>` | `buildSetTokenWhitelistTx({ caller, token, whitelisted })` & `buildOperation("set_token_whitelist", ...)` |
| `set_token_clawback_flag` | `caller: Address`, `token: Address`, `clawback_enabled: bool` | `caller.require_auth()` (admin only) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `set_allow_clawback_tokens` | `caller: Address`, `allowed: bool` | `caller.require_auth()` (admin only) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `handle_clawback` | `escrow_id: u64`, `amount: i128` | None (no `require_auth()`) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `sync_clawback` | `escrow_id: u64` | None (audits on-chain contract token balance vs `record.amount`) | `Result<i128, EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |

### 1.8 Rate Oracle & Volume Limits

| Function | Contract Arguments | Authorization (`require_auth`) | Return Type | TypeScript SDK Mapping (`packages/contract-client/src/index.ts`) |
|---|---|---|---|---|
| `configure_rate_oracle` | `caller: Address`, `oracle: Address`, `max_deviation_bps: u32` | `caller.require_auth()` (admin only; `0..=10_000`) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `set_token_volume_limit` | `caller: Address`, `token: Address`, `limit: i128` | `caller.require_auth()` (admin only; `limit >= 0`) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `set_volume_limit` | `caller: Address`, `token: Address`, `limit: i128` | `caller.require_auth()` (admin only; alias for `set_token_volume_limit`) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `set_institutional_anchor` | `caller: Address`, `anchor: Address`, `verified: bool` | `caller.require_auth()` (admin only) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `set_anchor_bypass` | `caller: Address`, `anchor: Address`, `bypass: bool` | `caller.require_auth()` (admin only; alias for `set_institutional_anchor`) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `reset_token_volume_tracker` | `caller: Address`, `token: Address` | `caller.require_auth()` (admin only) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |

### 1.9 KYC Oracle Attestation

| Function | Contract Arguments | Authorization (`require_auth`) | Return Type | TypeScript SDK Mapping (`packages/contract-client/src/index.ts`) |
|---|---|---|---|---|
| `register_kyc_oracle` | `caller: Address`, `oracle_pubkey: BytesN<32>`, `trusted: bool` | `caller.require_auth()` (admin only) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `verify_kyc_attestation` | `user: Address`, `profile_hash: BytesN<32>`, `attested_at: u64`, `signature: BytesN<64>`, `oracle_pubkey: BytesN<32>` | `user.require_auth()` (plus Ed25519 signature check for trusted oracle) | `Result<(), EscrowError>` | Not in `index.ts` (oracle signing helper `signKycCommitment` exists in `kyc.ts`, though note `kyc.ts` uses domain-separated payload while `lib.rs` verifies `profile_hash \|\| attested_at.to_le_bytes()`) |

### 1.10 Swap Routes

| Function | Contract Arguments | Authorization (`require_auth`) | Return Type | TypeScript SDK Mapping (`packages/contract-client/src/index.ts`) |
|---|---|---|---|---|
| `declare_swap_route` | `caller: Address`, `escrow_id: u64`, `route: SwapRoute` | `caller.require_auth()` (`record.payer` or admin) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |

### 1.11 Anchor Collateral Stake

| Function | Contract Arguments | Authorization (`require_auth`) | Return Type | TypeScript SDK Mapping (`packages/contract-client/src/index.ts`) |
|---|---|---|---|---|
| `anchor_stake` | `anchor: Address`, `token: Address`, `amount: i128` | `anchor.require_auth()` | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `slash_anchor_stake` | `caller: Address`, `anchor: Address`, `slash_amount: i128`, `token: Address`, `slash_recipient: Address` | `caller.require_auth()` (admin only) | `Result<(), EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |
| `anchor_unstake` | `anchor: Address`, `token: Address` | `anchor.require_auth()` (requires 14-day cooldown) | `Result<i128, EscrowError>` | Not in `index.ts` (use raw `client.contract.call`) |

### 1.12 Read-Only Getters (No `require_auth`)

| Function | Contract Arguments | Return Type | TypeScript SDK Mapping (`packages/contract-client/src/index.ts`) |
|---|---|---|---|
| `get_escrow` | `escrow_id: u64` | `Result<EscrowRecord, EscrowError>` | `buildGetEscrowTx(escrowId)`, `buildOperation("get_escrow", ...)`, & `parseEscrowRecord(rawVal)` |
| `get_escrows_paginated` | `start_id: u64`, `limit: u32` (clamped to `MAX_PAGE_SIZE = 50`) | `Vec<EscrowEntry>` | Not in `index.ts` |
| `get_counter` | *(none)* | `u64` | `buildOperation("get_counter", [])` |
| `get_admin` | *(none)* | `Result<Address, EscrowError>` | `buildOperation("get_admin", [])` |
| `get_treasury` | *(none)* | `Result<Address, EscrowError>` | `buildOperation("get_treasury", [])` |
| `get_fee_bps` | *(none)* | `u32` | `buildOperation("get_fee_bps", [])` |
| `is_token_whitelisted` | `token: Address` | `bool` | `buildIsTokenWhitelistedTx(token)` & `buildOperation("is_token_whitelisted", ...)` |
| `is_token_clawback_enabled` | `token: Address` | `bool` | Not in `index.ts` |
| `is_allow_clawback_tokens` | *(none)* | `bool` | Not in `index.ts` |
| `get_keeper_bounty_bps` | *(none)* | `u32` | Not in `index.ts` |
| `is_admin` | `account: Address` | `bool` | Not in `index.ts` |
| `get_admin_count` | *(none)* | `u32` | Not in `index.ts` |
| `get_proposal` | `proposal_id: u64` | `Result<WhitelistProposal, EscrowError>` | Not in `index.ts` |
| `get_version` | *(none)* | `u32` | Not in `index.ts` |
| `get_settlement_proposal` | `escrow_id: u64` | `Result<SettlementProposal, EscrowError>` | Not in `index.ts` |
| `get_hashlock` | `escrow_id: u64` | `Result<BytesN<32>, EscrowError>` | Not in `index.ts` |
| `get_secondary_beneficiary` | `escrow_id: u64` | `Result<Address, EscrowError>` | Not in `index.ts` |
| `get_token_volume_limit` | `token: Address` | `i128` | Not in `index.ts` |
| `get_volume_limit` | `token: Address` | `i128` (alias for `get_token_volume_limit`) | Not in `index.ts` |
| `get_token_hourly_volume` | `token: Address` | `i128` | Not in `index.ts` |
| `get_hourly_volume` | `token: Address` | `i128` (alias for `get_token_hourly_volume`) | Not in `index.ts` |
| `get_token_volume_tracker` | `token: Address` | `VolumeTracker` | Not in `index.ts` |
| `is_institutional_anchor` | `anchor: Address` | `bool` | Not in `index.ts` |
| `is_anchor_bypass` | `anchor: Address` | `bool` (alias for `is_institutional_anchor`) | Not in `index.ts` |
| `get_kyc_attestation` | `user: Address` | `Result<KycAttestation, EscrowError>` | Not in `index.ts` |
| `get_swap_route` | `escrow_id: u64` | `Result<SwapRoute, EscrowError>` | Not in `index.ts` |
| `get_anchor_stake` | `anchor: Address` | `Result<AnchorStake, EscrowError>` | Not in `index.ts` |

---

## 2. Onchain Escrow State Lifecycle

The smart contract uses four explicit `EscrowStatus` variants (`contracts/src/types.rs`):

```mermaid
stateDiagram-v2
    [*] --> Funded: create_escrow / create_escrow_with_params
    Funded --> Disbursed: release_to_anchor / release_split / accept_settlement / release_with_preimage / redirect_disbursement
    Funded --> Refunded: refund / claim_refund / cancel_escrow / clawback to zero
    Funded --> Disputed: resolve_dispute / rate oracle deviation exceeded
    Disputed --> Disputed: resolve_dispute (when RateDispute is active)
```

| State Variant | Description | UI Representation |
|---|---|---|
| `Funded` | Tokens locked in escrow contract | `Funded` |
| `Disbursed` | Escrow released to anchor, split commitments, settled counterparty, or fallback recipient | `Disbursed` |
| `Refunded` | Escrow returned to depositor (timelock refund, early cancel, or full clawback alignment) | `Refunded` |
| `Disputed` | Escrow split/settled by admin arbiter or frozen by rate-oracle deviation check | `Disputed` |

> ⚠️ **State Correction**: The app previously rendered `Funded → Disbursed → Settled`. The contract contains **no `Settled` variant**. The frontend status display strictly reflects `Funded`, `Disbursed`, `Refunded`, and `Disputed`.

---

## 3. Soroban Event Specification

### 3.1 Escrow & Disbursement Events (Decoded by SDK `watchEscrow` / Go Relay)

| Event Topic | Topic XDR Structure | Payload Type | Consumers |
|---|---|---|---|
| `created` | `[Symbol("created"), u64(escrow_id)]` | `(payer: Address, amount: i128, profile_hash: BytesN<32>)` | `packages/contract-client/src/events.ts` |
| `disbursed` | `[Symbol("disbursed"), u64(escrow_id)]` | `(profile_hash: BytesN<32>, payout_amount: i128)` | `packages/contract-client/src/events.ts`, `services/relay` |
| `split_disb` | `[Symbol("split_disb"), u64(escrow_id), u32(index)]` | `(recipient: Address, amount: i128, commitment_hash: BytesN<32>)` | `packages/contract-client/src/events.ts` |
| `refunded` | `[Symbol("refunded"), u64(escrow_id)]` | `i128(available_amount)` | `packages/contract-client/src/events.ts` |
| `keeper_refund` | `[Symbol("keeper_refund"), u64(escrow_id)]` | `(caller: Address, bounty: i128, payer: Address, refund_amount: i128)` | `packages/contract-client/src/events.ts` |
| `dispute_resolved` | `[Symbol("dispute_resolved"), u64(escrow_id)]` | `(payer_amount: i128, beneficiary_amount: i128)` | `packages/contract-client/src/events.ts` |
| `ClawbackHandled` | `[Symbol("ClawbackHandled"), Address(token)]` | `(escrow_id: u64, deficit_or_handled_amount: i128)` | `packages/contract-client/src/events.ts` |

> ⚠️ **Event Format**: For `disbursed`, the contract emits topic `["disbursed", escrow_id]` and tuple payload `(profile_hash, payout_amount)`. The Go relay listener (`services/relay/internal/listener/subscriber.go`) decodes both the topic escrow ID and the payload profile hash and `i128` payout amount into `*big.Int`.

### 3.2 Additional Lifecycle, Stream, Governance & Module Events

| Event Topic | Topic XDR Structure | Payload Type | Emitted By |
|---|---|---|---|
| `cancelled` | `[Symbol("cancelled"), u64(escrow_id)]` | `(penalty: i128, refund: i128)` | `cancel_escrow` |
| `rate_dispute` | `[Symbol("rate_dispute"), u64(escrow_id)]` | `BytesN<32>(profile_hash)` | `release_to_anchor`, `release_split`, `release_with_preimage`, `redirect_disbursement` |
| `rate_oracle_set` | `[Symbol("rate_oracle_set"), Address(caller)]` | `(oracle: Address, max_deviation_bps: u32)` | `configure_rate_oracle` |
| `stream_created` | `[Symbol("stream_created"), u64(stream_id)]` | `(payer: Address, beneficiary: Address, amount: i128, end_time: u64)` | `create_stream` |
| `stream_withdrawn` | `[Symbol("stream_withdrawn"), u64(stream_id)]` | `i128(amount)` | `stream_withdraw` |
| `stream_terminated` | `[Symbol("stream_terminated"), u64(stream_id)]` | `i128(refund)` | `terminate_stream` |
| `settlement_proposed` | `[Symbol("settlement_proposed"), u64(escrow_id)]` | `(caller: Address, payer_bps: u32)` | `propose_settlement(_by)` |
| `settlement_accepted` | `[Symbol("settlement_accepted"), u64(escrow_id)]` | `(payer_amount: i128, beneficiary_amount: i128)` | `accept_settlement(_by)` |
| `hashlock_set` | `[Symbol("hashlock_set"), u64(escrow_id)]` | `(caller: Address, hashlock: BytesN<32>)` | `set_hashlock` |
| `preimage_released` | `[Symbol("preimage_released"), u64(escrow_id)]` | `(beneficiary: Address, payout_amount: i128)` | `release_with_preimage` |
| `secondary_beneficiary_set` | `[Symbol("secondary_beneficiary_set"), u64(escrow_id)]` | `(caller: Address, secondary_beneficiary: Address)` | `set_secondary_beneficiary` |
| `fallback_disbursed` | `[Symbol("fallback_disbursed"), u64(escrow_id)]` | `(fallback: Address, payout_amount: i128)` | `redirect_disbursement`, `release_fallback` |
| `whitelist` | `[Symbol("whitelist"), Address(token)]` | `bool(whitelisted)` | `set_token_whitelist`, `confirm_token_whitelist` |
| `whitelist_proposed` | `[Symbol("whitelist_proposed"), u64(proposal_id)]` | `(token: Address, whitelisted: bool, caller: Address)` | `propose_token_whitelist` |
| `whitelist_confirmed` | `[Symbol("whitelist_confirmed"), u64(proposal_id)]` | `(token: Address, whitelisted: bool)` | `confirm_token_whitelist` |
| `clawback_flag_set` | `[Symbol("clawback_flag_set"), Address(token)]` | `bool(clawback_enabled)` | `set_token_clawback_flag` |
| `allow_clawback_set` | `[Symbol("allow_clawback_set"), Address(caller)]` | `bool(allowed)` | `set_allow_clawback_tokens` |
| `bounty_bps_set` | `[Symbol("bounty_bps_set"), Address(caller)]` | `u32(bounty_bps)` | `set_keeper_bounty_bps` |
| `admin_added` | `[Symbol("admin_added"), Address(new_admin)]` | `Address(caller)` | `add_admin` |
| `admin_removed` | `[Symbol("admin_removed"), Address(admin_to_remove)]` | `Address(caller)` | `remove_admin` |
| `contract_upgraded` | `[Symbol("contract_upgraded"), BytesN<32>(new_wasm_hash)]` | `Address(caller)` | `upgrade` |
| `state_migrated` | `[Symbol("state_migrated"), u32(target_version)]` | `Address(caller)` | `migrate` |
| `volume_limit_set` | `[Symbol("volume_limit_set"), Address(token)]` | `i128(limit)` | `set_token_volume_limit`, `set_volume_limit` |
| `volume_tracker_reset` | `[Symbol("volume_tracker_reset"), Address(token)]` | `Address(caller)` | `reset_token_volume_tracker` |
| `institutional_anchor_set` | `[Symbol("institutional_anchor_set"), Address(anchor)]` | `bool(verified)` | `set_institutional_anchor`, `set_anchor_bypass` |
| `kyc_oracle_updated` | `[Symbol("kyc_oracle_updated"), Address(caller)]` | `(oracle_pubkey: BytesN<32>, trusted: bool)` | `register_kyc_oracle` |
| `kyc_verified` | `[Symbol("kyc_verified"), Address(user)]` | `(profile_hash: BytesN<32>, oracle_pubkey: BytesN<32>)` | `verify_kyc_attestation` |
| `swap_route_set` | `[Symbol("swap_route_set"), u64(escrow_id)]` | `(router: Address, min_return_amount: i128)` | `declare_swap_route` |
| `anchor_staked` | `[Symbol("anchor_staked"), Address(anchor)]` | `i128(amount)` | `anchor_stake` |
| `anchor_slashed` | `[Symbol("anchor_slashed"), Address(anchor)]` | `i128(slash_amount)` | `slash_anchor_stake` |
| `anchor_unstaked` | `[Symbol("anchor_unstaked"), Address(anchor)]` | `i128(amount)` | `anchor_unstake` |

---

## 4. Numeric & Data Domain Mapping

| Data Field | Contract Type | SDK / TypeScript Type | Go Relay Type | Boundary Enforcement |
|---|---|---|---|---|
| `amount`, `rate_per_second`, `limit` | `i128` | `bigint` | `*big.Int` | Integer-safe conversion (`toStroops` / `fromStroops`); no JS floating-point for transaction construction |
| `escrow_id`, `stream_id`, `proposal_id` | `u64` | `bigint` | `uint64` | Native unsigned 64-bit integer |
| `lock_duration`, `duration`, `attested_at` | `u64` | `bigint` | `uint64` | Unix timestamps / durations in seconds (`calculateSafeUnlockTime` adds consensus drift margin) |
| `profile_hash`, `hashlock`, `commitment_hash` | `BytesN<32>` | `string` (64-char hex) / `Uint8Array` | `[32]byte` / hex | Strictly validated 32-byte digest (`BytesN<32>`) |
| `signature` (KYC Ed25519) | `BytesN<64>` | `string` (128-char hex) | `[64]byte` | 64-byte Ed25519 signature over `profile_hash \|\| attested_at.to_le_bytes()` |
| `fee_bps`, `bounty_bps` | `u32` | `number` | N/A | Validated range `0 <= bps <= 1000` (max 10%) |
| `payer_bps`, `beneficiary_bps`, `cancellation_penalty_bps`, `max_deviation_bps` | `u32` | `number` | N/A | Validated range `0 <= bps <= 10000` (splits sum to `10000`) |
