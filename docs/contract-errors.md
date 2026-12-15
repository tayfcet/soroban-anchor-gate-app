# Smart Contract Error Reference (`EscrowError`)

This document is the authoritative error catalogue for the Soroban `EscrowGate` smart contract ([`contracts/src/errors.rs`](../contracts/src/errors.rs)) and describes how the TypeScript SDK ([`packages/contract-client/src/errors.ts`](../packages/contract-client/src/errors.ts)) maps, parses, and remediates each contract error code (`#1`–`#38`).

See also: [contract-parity.md](./contract-parity.md) for public contract entrypoints, state transitions, and event schemas.

---

## TypeScript SDK Error Handling Overview

When Soroban RPC rejects a simulation or transaction, it typically returns a diagnostic string containing `HostError: Error(Contract, #N)` or an error object carrying a numeric contract code. `@soroban-anchor-gate/contract-client` exposes three helpers in [`packages/contract-client/src/errors.ts`](../packages/contract-client/src/errors.ts):

- `parseContractError(failure, { contractId })`: Extracts a contract error code from raw diagnostic strings, `Error` instances, simulation responses (`{ error }`), or structured objects (`contractErrorCode`, `contractError`, `code`) and returns a typed `ContractError` instance (or `undefined` when no contract code is present).
- `contractErrorFromCode(code, details)`: Maps a numeric `EscrowError` code directly to a typed `ContractError` subclass.
- `describeContractError(code)`: Formats a one-line user-facing description plus remediation text.
- `isContractError(value)`: Type guard narrowing an unknown failure to `ContractError`.

### SDK Coverage Notes

| Code Range | `packages/contract-client/src/errors.ts` | `packages/contract-client/src/simulation.ts` | `packages/contract-client/src/index.ts` |
|---|---|---|---|
| `#1` – `#12` | Typed `ContractErrorCode` + dedicated `ContractError` subclass | Included in `ESCROW_ERROR_DIAGNOSTICS` | Included in legacy `EscrowError` enum |
| `#13` – `#24` | Typed `ContractErrorCode` + dedicated `ContractError` subclass | Included in `ESCROW_ERROR_DIAGNOSTICS` | Not in `EscrowError`; use `ContractErrorCode` |
| `#25` – `#30` | Typed `ContractErrorCode` + dedicated `ContractError` subclass | Treated as unknown code in `simulateCreateEscrow` | Not in `EscrowError`; use `ContractErrorCode` |
| `#31` – `#38` | Returns `UnknownContractError` (`instanceof ContractError`, `error.code === N`) | Treated as unknown code in `simulateCreateEscrow` | Not in `EscrowError`; inspect `error.code` |

```ts
import {
  ContractError,
  UnlockTimeNotReachedError,
  isContractError,
  parseContractError,
} from "@soroban-anchor-gate/contract-client";

const failure = parseContractError(simulationOrTxError, {
  contractId: config.contractId,
});

if (failure instanceof UnlockTimeNotReachedError) {
  console.warn(failure.message);
  console.info(failure.remediation);
} else if (isContractError(failure)) {
  // Covers codes #1-#30 and UnknownContractError for newer codes (#31-#38)
  console.error(`Contract error #${failure.code} (${failure.errorName}): ${failure.message}`);
}
```

---

## Complete `EscrowError` Catalogue (`#1`–`#38`)

### Core Initialization, Authorization & Lifecycle (`#1`–`#12`)

| Code | Rust `EscrowError` Variant | Trigger Conditions & Causes (`contracts/src/lib.rs`) | TypeScript SDK Mapping (`errors.ts`) | Remediation |
|---|---|---|---|---|
| `1` | `NotInitialized` | Contract storage lacks `Admin`, `EscrowCounter`, `Treasury`, or `RateOracle`/`MaxRateDeviationBps` (when rate validation runs). | `ContractErrorCode.NotInitialized` → `NotInitializedError` | Deploy and initialize the contract via `init(admin, treasury, fee_bps)` before invoking operational methods; if rate validation fails, call `configure_rate_oracle` first. |
| `2` | `AlreadyInitialized` | `init` is called when `DataKey::Admin` already exists in instance storage. | `ContractErrorCode.AlreadyInitialized` → `AlreadyInitializedError` | Do not re-initialize; reuse the existing contract deployment or deploy a new contract instance. |
| `3` | `Unauthorized` | Caller fails `require_auth()` or role check: non-admin invoking admin methods; non-payer calling `cancel_escrow` or `terminate_stream`; caller other than payer/admin calling `release_to_anchor`, `release_split`, `set_hashlock`, `set_secondary_beneficiary`, `redirect_disbursement`, `release_fallback`, or `declare_swap_route`; caller other than payer/beneficiary calling `propose_settlement_by`; caller other than proposer's counterparty calling `accept_settlement_by`; untrusted `oracle_pubkey` in `verify_kyc_attestation`; token mismatch on `anchor_stake`, `slash_anchor_stake`, or `anchor_unstake`. | `ContractErrorCode.Unauthorized` → `UnauthorizedError` | Sign the transaction with the exact expected `payer`, `beneficiary`, `anchor`, or registered `admin` account, verify `oracle_pubkey` is registered via `register_kyc_oracle`, and ensure stake operations use the anchor's bound token. |
| `4` | `EscrowNotFound` | No persistent record exists for `DataKey::Escrow(escrow_id)`, `DataKey::EscrowTerms(escrow_id)` (in `create_escrow_with_params`), or `DataKey::Stream(stream_id)` (in `stream_withdraw` / `terminate_stream`). | `ContractErrorCode.EscrowNotFound` → `EscrowNotFoundError` | Verify the `escrow_id` or `stream_id` and confirm you are querying the intended contract ID and Stellar network. |
| `5` | `InvalidStatus` | Escrow status is not `Funded` for release, cancel, refund, clawback sync, settlement proposal/acceptance, hashlock setup, secondary beneficiary setup, fallback disbursement, or swap route declaration; `resolve_dispute` called when status is neither `Funded` nor a rate-oracle `Disputed` escrow; or `terminate_stream` called on an already terminated stream. | `ContractErrorCode.InvalidStatus` → `InvalidStatusError` | Query `get_escrow(escrow_id)` before submitting; release, cancel, refund, and settlement require `Funded`, and completed/disputed escrows cannot be re-executed (except rate-oracle disputes via `resolve_dispute`). |
| `6` | `UnlockTimeNotReached` | `claim_refund` or `refund` is invoked while `env.ledger().timestamp() < record.unlock_timestamp`. | `ContractErrorCode.UnlockTimeNotReached` → `UnlockTimeNotReachedError` | Wait until `unlock_timestamp` has passed on the ledger clock, or have the payer/admin release funds early via `release_to_anchor` or `cancel_escrow`. |
| `7` | `UnlockTimePassed` | `cancel_escrow` or `release_with_preimage` is called when `env.ledger().timestamp() >= record.unlock_timestamp`, or `terminate_stream` is called when `now >= stream.end_time`. | `ContractErrorCode.UnlockTimePassed` → `UnlockTimePassedError` | Use `refund` or `claim_refund` after an escrow's lock expires, or `stream_withdraw` for an expired stream; create a new escrow/stream with a future deadline if needed. |
| `8` | `ZeroAmount` | Non-positive `amount <= 0` in `create_escrow`, `handle_clawback`, or `anchor_stake`; `slash_amount <= 0` in `slash_anchor_stake`; `rate_per_second <= 0` or `duration == 0` in `create_stream`; `committed_rate <= 0` in `create_escrow_with_params`; or rate oracle returns `execution_rate <= 0`. | `ContractErrorCode.ZeroAmount` → `ZeroAmountError` | Pass strictly positive integer amounts in the token's smallest unit (use `toStroops`), positive stream rate and duration, and ensure the configured `RateOracle` returns a positive rate. |
| `9` | `InvalidBps` | `fee_bps > 1000` in `init`, `bounty_bps > 1000` in `set_keeper_bounty_bps`, or `max_deviation_bps > 10_000` / `cancellation_penalty_bps > 10_000` / `payer_bps > 10_000` in `configure_rate_oracle`, `create_escrow_with_params`, or `propose_settlement_by`. | `ContractErrorCode.InvalidBps` → `InvalidBpsError` | Keep protocol fee and keeper bounty in `0..=1000` (max 10%) and split/deviation/penalty basis points in `0..=10_000` (max 100%). |
| `10` | `ArithmeticOverflow` | Checked `i128`/`u64`/`u128` addition, subtraction, or multiplication overflow/underflow during counter increments, lock timestamps, fee/referral/penalty/bounty/dispute/rate math, stream duration × rate, or stake balance updates. | `ContractErrorCode.ArithmeticOverflow` → `ArithmeticOverflowError` | Reduce amounts, rates, or lock durations so all intermediate products and sums stay within signed 128-bit (`i128`) and unsigned 64-bit (`u64`) bounds. |
| `11` | `TokenNotWhitelisted` | Whitelist enforcement is active (`WhitelistActive == true`) and `TokenWhitelisted(token)` is not `true` during `create_escrow`, `create_stream`, or `anchor_stake`. | `ContractErrorCode.TokenNotWhitelisted` → `TokenNotWhitelistedError` | Ask an admin to approve the token via `set_token_whitelist` or the two-step `propose_token_whitelist` + `confirm_token_whitelist` flow. |
| `12` | `InvalidDisputeSplit` | In `resolve_dispute`, `(payer_bps as u64) + (beneficiary_bps as u64) != 10_000`. | `ContractErrorCode.InvalidDisputeSplit` → `InvalidDisputeSplitError` | Supply non-negative `payer_bps` and `beneficiary_bps` values that sum to exactly `10000` (100%). |

### Split Disbursements, Clawbacks, Multi-Admin Governance & Upgrades (`#13`–`#24`)

| Code | Rust `EscrowError` Variant | Trigger Conditions & Causes (`contracts/src/lib.rs`) | TypeScript SDK Mapping (`errors.ts`) | Remediation |
|---|---|---|---|---|
| `13` | `EmptyDisbursement` | `release_split` is called with an empty `commitments` vector (`len == 0`). | `ContractErrorCode.EmptyDisbursement` → `EmptyDisbursementError` | Provide at least one `DisbursementCommitment` entry, or use `release_to_anchor` for single-destination disbursement. |
| `14` | `TooManyDisbursements` | `release_split` receives more than `MAX_DISBURSEMENT_COMMITMENTS` (`10`) commitment legs. | `ContractErrorCode.TooManyDisbursements` → `TooManyDisbursementsError` | Limit each `release_split` call to at most 10 commitment entries, or divide payouts across multiple escrows. |
| `15` | `InvalidDisbursementAmount` | Any `DisbursementCommitment` entry in `release_split` has `commitment.amount <= 0`. | `ContractErrorCode.InvalidDisbursementAmount` → `InvalidDisbursementAmountError` | Ensure every commitment leg carries a strictly positive `i128` amount in base units. |
| `16` | `DisbursementMismatch` | The sum of `commitment.amount` across all legs in `release_split` does not equal the net distributable balance (`distributable_base - fee_amount`). | `ContractErrorCode.DisbursementMismatch` → `DisbursementMismatchError` | Recompute `distributable = available_amount - floor(available_amount * fee_bps / 10_000)` and make all leg amounts sum exactly to `distributable`. |
| `17` | `ClawbackNotAllowed` | Global `AllowClawbackTokens` is `false` and `TokenClawbackFlag(token)` is `true` when invoking `create_escrow` or `create_stream`. | `ContractErrorCode.ClawbackNotAllowed` → `ClawbackNotAllowedError` | Use an approved token without clawback enabled, or have an admin update policy via `set_allow_clawback_tokens` or `set_token_clawback_flag`. |
| `18` | `ProposalNotFound` | No `WhitelistProposal(proposal_id)` exists in `confirm_token_whitelist` or `get_proposal`, or no `SettlementProposal(escrow_id)` exists in `accept_settlement`, `accept_settlement_by`, or `get_settlement_proposal`. | `ContractErrorCode.ProposalNotFound` → `ProposalNotFoundError` | Verify the `proposal_id` or `escrow_id` and confirm a proposal was created (`propose_token_whitelist` or `propose_settlement(_by)`) and not already accepted/removed. |
| `19` | `ProposalAlreadyExecuted` | `confirm_token_whitelist` is called on a `WhitelistProposal` whose `executed` flag is already `true`. | `ContractErrorCode.ProposalAlreadyExecuted` → `ProposalAlreadyExecutedError` | Do not re-confirm the proposal; check `is_token_whitelisted(token)` to verify the whitelist state is already applied. |
| `20` | `CannotConfirmOwnProposal` | In `confirm_token_whitelist`, `caller == proposal.proposer`. | `ContractErrorCode.CannotConfirmOwnProposal` → `CannotConfirmOwnProposalError` | Have a second, distinct registered admin sign and submit `confirm_token_whitelist`. |
| `21` | `AdminAlreadyExists` | `add_admin` is called for an address that is already the primary admin or present in `AdminRegistry`. | `ContractErrorCode.AdminAlreadyExists` → `AdminAlreadyExistsError` | Check `is_admin(account)` first and skip duplicate registration. |
| `22` | `CannotRemoveLastAdmin` | `remove_admin` is called when `AdminCount <= 1`. | `ContractErrorCode.CannotRemoveLastAdmin` → `CannotRemoveLastAdminError` | Call `add_admin` to add a replacement administrator before removing the existing admin. |
| `23` | `AdminNotFound` | `remove_admin` targets an address that is not a registered admin. | `ContractErrorCode.AdminNotFound` → `AdminNotFoundError` | Verify the target address with `is_admin(account)` before calling `remove_admin`. |
| `24` | `MigrationFailed` | `migrate` is called with `target_version <= current_version`. | `ContractErrorCode.MigrationFailed` → `MigrationFailedError` | Query `get_version()` first and pass a `target_version` strictly greater than the stored `ContractVersion`. |

### Rate Limiting, Reentrancy, HTLC Hashlocks & Fallback Routing (`#25`–`#30`)

| Code | Rust `EscrowError` Variant | Trigger Conditions & Causes (`contracts/src/lib.rs`) | TypeScript SDK Mapping (`errors.ts`) | Remediation |
|---|---|---|---|---|
| `25` | `HourlyVolumeLimitExceeded` | Non-exempt payer (not admin and not `is_institutional_anchor`) exceeds the token's rolling 3,600-second inflow cap (`tracker.volume + amount > volume_limit`) in `create_escrow` or `create_stream`. | `ContractErrorCode.HourlyVolumeLimitExceeded` → `HourlyVolumeLimitExceededError` | Wait for the 1-hour rolling window (`get_token_volume_tracker`) to roll over, reduce deposit size, or ask an admin to raise/reset the limit or mark an institutional anchor via `set_institutional_anchor`. |
| `26` | `InvalidVolumeLimit` | `set_token_volume_limit` or `set_volume_limit` is called with `limit < 0`. | `ContractErrorCode.InvalidVolumeLimit` → `InvalidVolumeLimitError` | Supply a non-negative integer `i128` limit (`0` disables the per-token volume limit). |
| `27` | `ReentrancyDetected` | `ReentrancyGuard::enter` detects `DataKey::ReentrancyLock` already set in temporary storage during a nested re-entrant contract invocation. | `ContractErrorCode.ReentrancyDetected` → `ReentrancyDetectedError` | Do not invoke `EscrowGate` re-entrantly from token hooks or cross-contract callbacks; submit separate top-level calls. |
| `28` | `InvalidPreimage` | In `release_with_preimage`, `env.crypto().sha256(&preimage)` does not match the committed `BytesN<32>` hashlock. | `ContractErrorCode.InvalidPreimage` → `InvalidPreimageError` | Verify the raw preimage bytes hash via SHA-256 to the exact 32-byte digest returned by `get_hashlock(escrow_id)` and retry before `unlock_timestamp`. |
| `29` | `HashlockNotSet` | `get_hashlock` or `release_with_preimage` is called for an escrow with no stored `DataKey::Hashlock(escrow_id)`. | `ContractErrorCode.HashlockNotSet` → `HashlockNotSetError` | Set a hashlock at creation (`create_escrow_with_params`) or via `set_hashlock`, or release via `release_to_anchor` instead. |
| `30` | `SecondaryBeneficiaryNotFound` | `get_secondary_beneficiary`, `redirect_disbursement`, or `release_fallback` is called when no `DataKey::SecondaryBeneficiary(escrow_id)` is stored. | `ContractErrorCode.SecondaryBeneficiaryNotFound` → `SecondaryBeneficiaryNotFoundError` | Register a fallback recipient at creation (`create_escrow_with_params`) or via `set_secondary_beneficiary` before invoking fallback disbursement. |

### KYC Attestation, Atomic Swap Bridge & Anchor Collateral Staking (`#31`–`#38`)

> **SDK Mapping Note**: In [`packages/contract-client/src/errors.ts`](../packages/contract-client/src/errors.ts), `ContractErrorCode` currently defines codes `1`–`30`. When the contract emits `#31`–`#38`, `contractErrorFromCode` and `parseContractError` return an `UnknownContractError` instance (which extends `ContractError` and preserves `error.code === 31..38`). Callers should check `error.code` directly alongside `isContractError(error)` until `errors.ts` adds dedicated subclasses for `#31`–`#38`.

| Code | Rust `EscrowError` Variant | Trigger Conditions & Causes (`contracts/src/lib.rs`) | TypeScript SDK Mapping (`errors.ts`) | Remediation |
|---|---|---|---|---|
| `31` | `InvalidKycSignature` | `verify_kyc_attestation` receives `attested_at > env.ledger().timestamp()` (future attestation timestamp). Note: an invalid Ed25519 signature causes `env.crypto().ed25519_verify` to trap at the Soroban host layer rather than returning `#31`. | `UnknownContractError` (`code: 31`) | Ensure the oracle's attestation timestamp is not ahead of the Stellar ledger close time and that the 64-byte signature covers `profile_hash (32B) \|\| attested_at.to_le_bytes() (8B)`. |
| `32` | `KycAttestationExpired` | In `verify_kyc_attestation`, either `now - attested_at > 86_400` (attestation older than 24 hours) or `attested_at <= existing.attested_at` (non-increasing timestamp replay). | `UnknownContractError` (`code: 32`) | Obtain a freshly signed KYC attestation from a trusted oracle with a strictly newer `attested_at` timestamp within the last 24 hours. |
| `33` | `KycNotVerified` | `get_kyc_attestation(user)` finds no stored `DataKey::KycAttestation(user)`. | `UnknownContractError` (`code: 33`) | Have the user submit a valid oracle attestation via `verify_kyc_attestation` before querying or relying on KYC status. |
| `34` | `SwapFailed` | `declare_swap_route` receives `route.token_path.len() < 2`, or `get_swap_route(escrow_id)` finds no stored `DataKey::SwapRoute(escrow_id)`. | `UnknownContractError` (`code: 34`) | Supply a valid `SwapRoute` with at least two token addresses in `token_path` (`[source_token, ..., target_token]`) via `declare_swap_route` before querying `get_swap_route`. |
| `35` | `SlippageExceeded` | `declare_swap_route` receives `route.min_return_amount <= 0`. | `UnknownContractError` (`code: 35`) | Set `route.min_return_amount` to a strictly positive `i128` minimum output amount matching your slippage tolerance. |
| `36` | `InsufficientStake` | `slash_anchor_stake` requests `slash_amount > stake.amount` for the anchor's active `AnchorStake`. | `UnknownContractError` (`code: 36`) | Query `get_anchor_stake(anchor)` first and cap `slash_amount` to at most the anchor's currently staked `amount`. |
| `37` | `StakeCooldownNotMet` | `anchor_unstake` is called before the 14-day cooldown (`14 * 24 * 3600 = 1,209,600` seconds) has elapsed since `stake.staked_at`. | `UnknownContractError` (`code: 37`) | Wait until `env.ledger().timestamp() >= stake.staked_at + 1_209_600` (14 days after the most recent stake deposit) before calling `anchor_unstake`. |
| `38` | `NoStakeFound` | `slash_anchor_stake`, `anchor_unstake`, or `get_anchor_stake` finds no `DataKey::AnchorStake(anchor)` entry. | `UnknownContractError` (`code: 38`) | Verify the anchor address and confirm the anchor has deposited collateral via `anchor_stake` (and has not already unstaked). |
