# TypeScript SDK Quickstart (`@soroban-anchor-gate/contract-client`)

Copy-pasteable TypeScript recipes for `@soroban-anchor-gate/contract-client` ([`packages/contract-client/src/index.ts`](../packages/contract-client/src/index.ts)). Every imported symbol below is verified directly against the package's root exports.

> **Prerequisite**: Install dependencies alongside `@stellar/stellar-sdk` (Node.js `>= 20.0.0`). See the generated API docs under [`docs/sdk-reference/`](./sdk-reference/index.html) for full symbol signatures.

---

## 1. Client & Network Configuration

Use the built-in network presets (`TESTNET`, `MAINNET`, `STANDALONE`) with `createNetworkConfig`, `createClientConfig`, and `EscrowGateClient`. `TESTNET` carries the repository-verified Testnet contract ID; `MAINNET` and `STANDALONE` require an explicit `contractId`.

```ts
import {
  EscrowGateClient,
  MAINNET,
  TESTNET,
  createClientConfig,
  createNetworkConfig,
  type ClientConfig,
} from "@soroban-anchor-gate/contract-client";

// Option A: Verified Stellar Testnet preset
export const testnetConfig: ClientConfig = createClientConfig(TESTNET);
export const client = new EscrowGateClient(testnetConfig);

// Option B: Custom RPC endpoint on Testnet (preserves Testnet passphrase)
const localTestnet = createNetworkConfig("testnet", {
  rpcUrl: "http://localhost:8000/soroban/rpc",
});
export const localClient = new EscrowGateClient(
  createClientConfig(localTestnet)
);

// Option C: Mainnet with an explicit deployed contract ID
export const mainnetConfig: ClientConfig = createClientConfig(
  MAINNET,
  "CBIHLECKLMXYK6FPHSGGVYF6AHNFRHR3T5EIFIS3PFQDFKDQWNR25PHT"
);
```

---

## 2. Exact Token Amounts & Banking Profile Hashing

Never use JavaScript `number` arithmetic for token amounts. Convert decimal strings to scaled `i128` `bigint` values with `toStroops` (and back with `fromStroops`), and hash beneficiary banking coordinates locally with `hashBankingProfileHex` so raw IBANs never reach Soroban RPC or the ledger.

```ts
import {
  fromStroops,
  hashBankingProfileHex,
  toStroops,
} from "@soroban-anchor-gate/contract-client";

// Exact decimal -> integer base units (7 decimals by default)
const amountStroops = toStroops("250.75"); // 2_507_500_000n
const formatted = fromStroops(amountStroops); // "250.75"

// Deterministic 32-byte (64-char hex) SHA-256 banking commitment
const profileHashHex = hashBankingProfileHex({
  iban: "de89 3704 0044 0532 0130 00",
  bic: "COBADEFFXXX",
});
```

---

## 3. Fetching SEP-38 Indicative Quotes

`getAnchorExchangeQuote` discovers `ANCHOR_QUOTE_SERVER` from the anchor's `/.well-known/stellar.toml` (via `discoverAnchorQuoteServer` / `parseAnchorQuoteServerFromToml`) and calls `GET /price`.

```ts
import {
  discoverAnchorQuoteServer,
  getAnchorExchangeQuote,
  type Sep38Quote,
} from "@soroban-anchor-gate/contract-client";

async function fetchQuote(): Promise<Sep38Quote> {
  // Optional: inspect the anchor's SEP-38 endpoint URL first
  const quoteServer = await discoverAnchorQuoteServer("testanchor.stellar.org");
  console.log("SEP-38 server:", quoteServer);

  const quote = await getAnchorExchangeQuote(
    "testanchor.stellar.org",
    "iso4217:USD",
    "stellar:USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    "100.00",
    { context: "sep31" }
  );

  console.log(`Rate: ${quote.price} (total: ${quote.totalPrice}), buy: ${quote.buyAmount}`);
  return quote;
}
```

---

## 4. Simulating & Creating an Escrow

> **Export Note**: `@soroban-anchor-gate/contract-client` does not export high-level `createEscrow` or `simulateAndPrepareTransaction` wrappers. Instead, `index.ts` exports `simulateCreateEscrow` (free pre-flight fee/footprint estimation), `EscrowGateClient.buildCreateEscrowTx`, `EscrowGateClient.buildOperation`, `EscrowGateClient.createTransactionBuilder`, and `parseContractError`. Combine those with `@stellar/stellar-sdk`'s `rpc.Server` (`prepareTransaction` / `sendTransaction`) and `pollTransactionStatus`.

```ts
import { TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import {
  CreateEscrowSimulationError,
  EscrowGateClient,
  FreighterAdapter,
  TESTNET,
  calculateSafeUnlockTime,
  createClientConfig,
  hashBankingProfileHex,
  parseContractError,
  pollTransactionStatus,
  simulateCreateEscrow,
  toStroops,
} from "@soroban-anchor-gate/contract-client";

async function createAndSubmitEscrow(params: {
  beneficiary: string;
  tokenContractId: string;
  iban: string;
  bic: string;
  amountDecimal: string;
  lockDurationSeconds: number;
}): Promise<string> {
  const config = createClientConfig(TESTNET);
  const client = new EscrowGateClient(config);
  const server = new rpc.Server(config.rpcUrl);

  // 1. Connect browser wallet (use MockWalletAdapter in headless tests)
  const wallet = new FreighterAdapter();
  const { address: payer } = await wallet.connect();

  // 2. Hash profile locally & compute exact integer amount
  const profileHashHex = hashBankingProfileHex({
    iban: params.iban,
    bic: params.bic,
  });
  const amount = toStroops(params.amountDecimal);

  // Optional: anchor an absolute deadline against ledger consensus time
  const safeUnlockTimestamp = await calculateSafeUnlockTime(
    params.lockDurationSeconds,
    { config, server }
  );
  console.log("Projected unlock timestamp:", safeUnlockTimestamp.toString());

  // 3. Simulate create_escrow for resource fees and contract validation
  try {
    const estimate = await simulateCreateEscrow(
      {
        config,
        payer,
        beneficiary: params.beneficiary,
        token: params.tokenContractId,
        amount,
        profileHashHex,
        lockDurationSeconds: BigInt(params.lockDurationSeconds),
      },
      { server }
    );
    console.log(
      "Estimated fee (stroops):",
      estimate.estimatedTransactionFeeStroops.toString(),
      "requiresRestore:",
      estimate.requiresRestore
    );
  } catch (err) {
    if (err instanceof CreateEscrowSimulationError) {
      console.error(`Simulation failed [${err.kind}]`, err.contractErrorCode, err.message);
    }
    throw err;
  }

  // 4. Build, prepare (assemble Soroban footprint/auth), sign, and submit
  const sourceAccount = await server.getAccount(payer);
  const args = client.buildCreateEscrowTx({
    payer,
    beneficiary: params.beneficiary,
    token: params.tokenContractId,
    amount,
    profileHashHex,
    lockDurationSeconds: BigInt(params.lockDurationSeconds),
  });

  const tx = client
    .createTransactionBuilder(sourceAccount)
    .addOperation(client.buildOperation("create_escrow", args))
    .setTimeout(30)
    .build();

  const preparedTx = await server.prepareTransaction(tx);
  const signedXdr = await wallet.signTransaction(preparedTx.toXDR(), {
    networkPassphrase: config.networkPassphrase,
    address: payer,
  });

  const signedEnvelope = TransactionBuilder.fromXDR(
    signedXdr,
    config.networkPassphrase
  );
  const sendResponse = await server.sendTransaction(signedEnvelope);
  if (sendResponse.status === "ERROR") {
    const parsed = parseContractError(sendResponse.errorResult, {
      contractId: config.contractId,
    });
    throw parsed ?? new Error(`Transaction rejected: ${sendResponse.status}`);
  }

  // 5. Poll with exponential backoff until ledger settlement
  const receipt = await pollTransactionStatus(sendResponse.hash, { config });
  return receipt.hash;
}
```

---

## 5. Offline Assembly & Transaction Batching (`batch.ts`)

`packages/contract-client/src/batch.ts` (re-exported by `index.ts`) provides `buildUnsignedXDR`, `decodeTransactionXDR`, and `submitSignedXDR` for air-gapped signing workflows, plus `TransactionSubmissionError` for typed retry/failure handling.

### 5.1 Air-Gapped / Offline Assembly & Submission (`buildUnsignedXDR` + `submitSignedXDR`)

Note that `buildUnsignedXDR` builds an unsimulated single-operation envelope for offline signing (suitable when fees/footprints are already known or for cold-storage signing workflows); for standard Soroban calls requiring dynamic footprint/auth assembly, prepare via `server.prepareTransaction(...)` first.

```ts
import { Keypair } from "@stellar/stellar-sdk";
import {
  EscrowGateClient,
  MockWalletAdapter,
  TESTNET,
  TransactionSubmissionError,
  buildUnsignedXDR,
  createClientConfig,
  decodeTransactionXDR,
  submitSignedXDR,
} from "@soroban-anchor-gate/contract-client";

async function offlineSignAndSubmit(sequence: string, escrowId: bigint) {
  const config = createClientConfig(TESTNET);
  const client = new EscrowGateClient(config);

  // Use a connected wallet adapter (FreighterAdapter in browsers, MockWalletAdapter in tests)
  const wallet = new MockWalletAdapter({
    keypair: Keypair.random(),
    networkPassphrase: config.networkPassphrase,
  });
  const { address: payer } = await wallet.connect();

  // 1. Offline/pure assembly (no RPC call made)
  const unsignedXdr = buildUnsignedXDR({
    sourceAccount: payer,
    sequence,
    contractId: config.contractId,
    method: "refund",
    args: client.buildRefundTx(escrowId),
    networkPassphrase: config.networkPassphrase,
    fee: "100000",
    timeoutSeconds: 60,
    memo: "escrow-refund-7",
  });

  // Optional inspection before signing
  const decoded = decodeTransactionXDR(unsignedXdr, config.networkPassphrase);
  console.log("Operations:", decoded.operations.length);

  // 2. Sign in wallet / offline signer
  const signedXdr = await wallet.signTransaction(unsignedXdr, {
    networkPassphrase: config.networkPassphrase,
    address: payer,
  });

  // 3. Submit signed XDR and poll until confirmation
  try {
    const submission = await submitSignedXDR(signedXdr, { config });
    console.log(`Settled tx ${submission.hash} in ledger ${submission.ledger}`);
    return submission;
  } catch (err) {
    if (err instanceof TransactionSubmissionError) {
      console.error(
        `Submission [${err.kind}] retryable=${err.retryable}:`,
        err.contractError?.remediation ?? err.message
      );
    }
    throw err;
  }
}
```

### 5.2 Multi-Operation Batching in One Transaction

`batch.ts` does not export a separate multi-op wrapper; instead, chain `.addOperation(...)` on `client.createTransactionBuilder(sourceAccount)` to submit multiple operations atomically in a single Stellar transaction (for example, initializing or whitelisting multiple tokens together, noting Soroban enforces one contract footprint per transaction when preparing):

```ts
import { rpc } from "@stellar/stellar-sdk";
import {
  EscrowGateClient,
  TESTNET,
  createClientConfig,
} from "@soroban-anchor-gate/contract-client";

async function buildAdminWhitelistBatch(
  admin: string,
  tokens: string[]
) {
  const config = createClientConfig(TESTNET);
  const client = new EscrowGateClient(config);
  const server = new rpc.Server(config.rpcUrl);
  const sourceAccount = await server.getAccount(admin);

  const builder = client.createTransactionBuilder(sourceAccount);
  for (const token of tokens) {
    builder.addOperation(
      client.buildOperation(
        "set_token_whitelist",
        client.buildSetTokenWhitelistTx({
          caller: admin,
          token,
          whitelisted: true,
        })
      )
    );
  }

  const tx = builder.setTimeout(30).build();
  return server.prepareTransaction(tx);
}
```

---

## 6. Recurring Payment Streams (`create_stream`, `stream_withdraw`, `terminate_stream`)

> **Export Note**: `contracts/src/lib.rs` exports `create_stream`, `stream_withdraw`, and `terminate_stream`, **but `packages/contract-client/src/index.ts` does not yet export dedicated stream helper methods** (nor are stream method names in `EscrowGateClient.buildOperation`'s literal union). Use `client.contract.call(...)` (exposed via the public `contract: Contract` property on `EscrowGateClient`) together with `@stellar/stellar-sdk`'s `Address` and `nativeToScVal`:

```ts
import { Address, TransactionBuilder, nativeToScVal, rpc } from "@stellar/stellar-sdk";
import {
  EscrowGateClient,
  TESTNET,
  createClientConfig,
  parseContractError,
  toStroops,
  type WalletAdapter,
} from "@soroban-anchor-gate/contract-client";

const config = createClientConfig(TESTNET);
const client = new EscrowGateClient(config);
const server = new rpc.Server(config.rpcUrl);

async function prepareSignAndSend(
  callerAddress: string,
  operation: ReturnType<typeof client.contract.call>,
  wallet: WalletAdapter
) {
  const account = await server.getAccount(callerAddress);
  const tx = client
    .createTransactionBuilder(account)
    .addOperation(operation)
    .setTimeout(30)
    .build();

  const prepared = await server.prepareTransaction(tx);
  const signedXdr = await wallet.signTransaction(prepared.toXDR(), {
    networkPassphrase: config.networkPassphrase,
    address: callerAddress,
  });

  const envelope = TransactionBuilder.fromXDR(
    signedXdr,
    config.networkPassphrase
  );
  const res = await server.sendTransaction(envelope);
  if (res.status === "ERROR") {
    throw (
      parseContractError(res.errorResult, { contractId: config.contractId }) ??
      new Error(`RPC rejected stream tx: ${res.status}`)
    );
  }
  return res.hash;
}

// 1. Create a recurring stream: total funded = rate_per_second * duration
export async function startStream(params: {
  payer: string;
  beneficiary: string;
  token: string;
  ratePerSecondDecimal: string;
  durationSeconds: bigint;
  wallet: WalletAdapter;
}) {
  const ratePerSecond = toStroops(params.ratePerSecondDecimal);
  const op = client.contract.call(
    "create_stream",
    new Address(params.payer).toScVal(),
    new Address(params.beneficiary).toScVal(),
    new Address(params.token).toScVal(),
    nativeToScVal(ratePerSecond, { type: "i128" }),
    nativeToScVal(params.durationSeconds, { type: "u64" })
  );
  return prepareSignAndSend(params.payer, op, params.wallet);
}

// 2. Withdraw accrued balance (must be signed by stream.beneficiary)
export async function withdrawStream(
  beneficiary: string,
  streamId: bigint,
  wallet: WalletAdapter
) {
  const op = client.contract.call(
    "stream_withdraw",
    nativeToScVal(streamId, { type: "u64" })
  );
  return prepareSignAndSend(beneficiary, op, wallet);
}

// 3. Terminate an active stream early and refund unvested tokens to payer
export async function stopStream(
  payer: string,
  streamId: bigint,
  wallet: WalletAdapter
) {
  const op = client.contract.call(
    "terminate_stream",
    nativeToScVal(streamId, { type: "u64" }),
    new Address(payer).toScVal()
  );
  return prepareSignAndSend(payer, op, wallet);
}
```

---

## 7. Watching Escrow Events & Inspecting TTL

`EscrowGateClient.watchEscrow` polls Soroban RPC in bounded 256-ledger windows and yields typed `EscrowEvent` records (`created`, `disbursed`, `split_disb`, `refunded`, `keeper_refund`, `dispute_resolved`, `clawback_handled`), while `inspectEscrowTTL` warns before persistent `DataKey::Escrow(id)` storage approaches expiration.

```ts
import {
  EscrowGateClient,
  TESTNET,
  createClientConfig,
  inspectEscrowTTL,
} from "@soroban-anchor-gate/contract-client";

const config = createClientConfig(TESTNET);
const client = new EscrowGateClient(config);

async function monitorEscrow(escrowId: bigint) {
  const ttl = await inspectEscrowTTL(escrowId, { config });
  console.log(ttl.recommendation);

  for await (const event of client.watchEscrow(escrowId)) {
    console.log(event.type, event.metadata.txHash);
    if (event.type === "disbursed" || event.type === "refunded") {
      break;
    }
  }
}
```
