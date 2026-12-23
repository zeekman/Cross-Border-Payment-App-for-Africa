# Smart Contracts

This directory contains Soroban smart contracts for the AfriPay cross-border payment platform.

## Contracts

| Contract | Description | Docs |
|---|---|---|
| `escrow/` | Three-party (sender/recipient/agent) trustless escrow for USDC remittances | [README](./escrow/README.md) |
| `agent-escrow/` | Trustless agent-mediated escrow variant for cross-border remittances | [README](./agent-escrow/README.md) |
| `dispute-resolution/` | On-chain three-party dispute resolution for escrowed payments | — |
| `fee-distributor/` | On-chain platform fee accumulation and withdrawal | — |
| `kyc-attestation/` | On-chain KYC status via SHA-256 hash (no raw PII stored on-chain) | — |
| `loyalty-token/` | SEP-41 compatible fungible loyalty token with tiered fee-discount redemption | — |
| `multisig-approval/` | Multisig proposal approval and signer key rotation | — |
| `recurring-payments/` | User-authorized recurring transfers without giving the contract custody of funds | [README](./recurring-payments/README.md) |
| `savings-vault/` | On-chain savings deposit/withdrawal vault | — |

Each contract is an independent crate — see its `Cargo.toml` and `src/lib.rs` for details where a dedicated README isn't yet written.

**Deployment:** [deploy.sh](./deploy.sh) — one command deploys, initialises and wires the full suite (see [Deployment](#deployment)).

## Storage & TTL

Every contract in this workspace manages Soroban storage TTLs explicitly. The full policy is
described in [Storage TTL policy](#storage-ttl-policy) below; the summary is:

| Contract | Persistent keys | TTL policy |
|---|---|---|
| `escrow/` | escrow records, dispute links | extend on every write and on read of the record |
| `agent-escrow/` | escrow records | extend on every write and on read of the record |
| `dispute-resolution/` | dispute records | extend on every write and on read of the record |
| `fee-distributor/` | fee balances, recipient records | extend on every write and on read of the record |
| `kyc-attestation/` | attestations per subject | extend on every write and on read of the record |
| `loyalty-token/` | balances, allowances | extend on every write and on read of the record |
| `multisig-approval/` | proposals, signer weights, quorum config | extend on every write and on read of the record |
| `recurring-payments/` | schedules | extend on every write and on read of the record |
| `savings-vault/` | vaults | extend on every write and on read of the record; long locks rely on periodic `accrue_interest` / `extend_ttl` calls |

**Rule:** every persistent write must be followed by an `extend_ttl` call for the written key
(and reads of a record extend its TTL where economical). Do not add a new persistent storage key
without adding the corresponding `extend_ttl` call and a test that proves the record survives
past its original TTL. Each contract README carries a "Storage & TTL" table listing
key → storage type → TTL policy.

## Storage TTL policy

Soroban storage entries expire: once an entry's TTL runs out it is **archived**, and any
transaction that reads it fails until the entry is restored with a `RestoreFootprint`
operation. Every contract therefore manages TTLs explicitly.

### Constants

Each contract defines four constants in `src/lib.rs` (values in ledgers; ~5s per ledger):

| Constant | Value | Meaning |
|---|---|---|
| `INSTANCE_LIFETIME_THRESHOLD` | `17_280` (~1 day) | Bump instance TTL only when it falls below this |
| `INSTANCE_BUMP_AMOUNT` | `518_400` (~30 days) | Extend instance TTL to this many ledgers from now |
| `PERSISTENT_LIFETIME_THRESHOLD` | `120_960` (~7 days) | Bump a persistent entry only when below this |
| `PERSISTENT_BUMP_AMOUNT` | `518_400` (~30 days) | Extend a persistent entry to this many ledgers from now |

```rust
const INSTANCE_LIFETIME_THRESHOLD: u32 = 17_280;   // ~1 day
const INSTANCE_BUMP_AMOUNT: u32 = 518_400;         // ~30 days
const PERSISTENT_LIFETIME_THRESHOLD: u32 = 120_960; // ~7 days
const PERSISTENT_BUMP_AMOUNT: u32 = 518_400;       // ~30 days
```

### What lives where

- **`instance()`** — small global config and counters, bumped on *every* public entry point:
  `Admin`, `Paused`, `PendingUpgrade`, token/USDC address, fee bps, and counters.
  An archived `Admin` key would break `pause`, `execute_upgrade`, and every admin function,
  so instance TTL is extended unconditionally at the top of each entry point:
  ```rust
  env.storage()
      .instance()
      .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
  ```
- **`persistent()`** — per-record data: escrows, vaults, schedules, KYC attestations,
  loyalty balances, disputes, multisig proposals. The TTL is extended whenever the record is
  read or written:
  ```rust
  env.storage().persistent().extend_ttl(
      &key,
      PERSISTENT_LIFETIME_THRESHOLD,
      PERSISTENT_BUMP_AMOUNT,
  );
  ```

**Rule:** every public entry point extends the instance TTL, and every persistent record that
is touched (read *or* written) has its TTL extended. Do not add a new storage key without
adding the corresponding `extend_ttl` call.

### Keeper job

Long-lived records that are not touched by user activity (e.g. active vaults with distant
unlock times) are bumped by a backend keeper job in `backend/src/jobs/`, which periodically
submits transactions that extend the TTL of records nearing expiry.

### Restoring archived entries

If an entry has already been archived (e.g. a contract was idle for more than ~30 days):

1. Find the archived keys — the Stellar RPC `getLedgerEntries` response reports entries with
   `liveUntilLedgerSeq` in the past, and `simulateTransaction` returns the
   `restorePreamble` (the ledger footprint to restore) for any call that touches them.
2. Submit a `RestoreFootprint` operation with that footprint, signed by any funded account:
   ```bash
   stellar contract restore \
     --id <CONTRACT_ID> \
     --source <identity> \
     --network testnet
   ```
   (or build the `RestoreFootprint` op manually from the `restorePreamble` returned by
   `simulateTransaction`).
3. Re-run the original call. The entry's TTL is extended again by the contract's
   `extend_ttl` logic, so no further action is needed.

### Testing TTL behaviour

Tests advance the ledger sequence past the default TTL and assert records remain readable
after activity:

```rust
env.ledger().set_sequence_number(1_000_000);
// ... call an entry point that touches the record ...
env.ledger().set_sequence_number(1_000_000 + INSTANCE_BUMP_AMOUNT + 1);
// record is still readable because the entry point extended its TTL
```
## Typed bindings

The backend talks to contracts through typed TypeScript clients generated from each contract's
WASM spec, committed under `backend/src/contracts/generated/<contract>/`.

Regenerate them with:

```bash
bash contracts/scripts/generate-bindings.sh          # rebuild WASM + rewrite bindings
bash contracts/scripts/generate-bindings.sh --check  # what CI runs: fails on any drift
```

The script needs `cargo` (with the `wasm32-unknown-unknown` target) and the `stellar` CLI.

### Changing a contract interface

1. Change the function signature, types or events in `contracts/<contract>/src/`.
2. Run `bash contracts/scripts/generate-bindings.sh`.
3. Commit the contract change **and** the regenerated files under
   `backend/src/contracts/generated/` in the same PR.
4. Update the backend caller(s) to match the new signature.

The `Contract bindings up to date` CI job re-runs the generator and fails if the committed
bindings differ from the output, so a contract change without regenerated bindings cannot merge.

## Admin rotation

All nine contracts above support a **two-step admin rotation** (SC-120 / SC-190). The flow is:

1. `propose_admin(admin, new_admin)` — the current admin authorizes the call. The proposed admin is
   stored as `PendingAdmin` together with an ETA of **24 hours** from the current ledger timestamp.
   Emits `AdminProposed { admin, new_admin, eta }`.
2. `accept_admin(new_admin)` — the *new* admin must sign (`new_admin.require_auth()`) and the ledger
   timestamp must be `>= eta`. On success `Admin` is swapped to `new_admin`, `PendingAdmin` is
   cleared, and `AdminChanged { old, new }` is emitted.
3. `cancel_admin_proposal(admin)` — the current admin can cancel a pending proposal at any time.
   Emits `AdminCancelled { admin, new_admin }`.

Notes:

- Rotation cannot complete without the new admin's signature, and cannot complete before the 24 h
  delay elapses. Both are enforced on-chain and covered by tests.
- Once `accept_admin` succeeds, the old admin loses **all** privileges immediately (e.g. `pause`,
  `unpause`, fee withdrawal, KYC revocation, upgrades). Calls made with the old key fail auth.
- **Recommendation:** the admin should be a multisig account, or the `multisig-approval` contract
  itself, so that a single lost or compromised key cannot take over or lock out governance.

## Reserved error codes

Error codes **900–999** are reserved for `GovernanceError` in the shared `afripay-governance` crate,
so a governance failure has the same code in every contract. Contract-specific `Error` enums must not
use codes in this range.

| Code | Variant |
|---|---|
| 900 | `UpgradeAlreadyPending` |
| 901 | `TimelockNotElapsed` |
| 902 | `NoPendingUpgrade` |
| 903 | `ContractPaused` |
| 904 | `AlreadyPaused` |
| 905 | `NotPaused` |
| 906 | `InvalidMigrationVersion` |

The backend maps these codes under `common.codes` in `backend/src/config/contractErrors.json`.

## Events

All contracts publish events with stable topics so the backend indexer
(`backend/src/jobs/contractEventIndexer.js`) can build history and trigger notifications.

### Event topic convention

New events, and any existing event that is changed, must follow this layout so the indexer can
filter every contract the same way:

| Position | Contents | Example |
|---|---|---|
| `topic[0]` | Contract namespace (`Symbol`, short snake_case) | `Symbol("escrow")`, `Symbol("agent_esc")`, `Symbol("kyc")` |
| `topic[1]` | Event name in snake_case (`Symbol`) | `fees_withdrawn`, `admin_proposed`, `ms_approved` |
| `topic[2..]` | Indexed identifiers only (escrow id, user address, tx id) | `escrow_id`, `user` |
| `data` | `#[contracttype]` struct carrying the full payload | `FeesWithdrawn { admin, amount, recipient }` |

Rules:

- Put identifiers that an indexer filters on in topics; put everything else in `data`. Do not
  place payload values (tiers, amounts, hashes) in topics.
- Use `#[contractevent]` (soroban-sdk 22+) where available, so the event appears in the contract spec.
- Names are snake_case in topics. Rust struct names for `data` stay PascalCase.
- Changing an event's topics or payload is a breaking change for indexers. Record the old and new
  names in `contracts/UPGRADING.md` in the same PR.

Example of the target shape for a fee withdrawal: topics `("escrow", "fees_withdrawn")`, data a
struct with `admin`, `amount` and `recipient` fields.

Events that predate this convention are still emitted with their legacy topics until they are
migrated. Known legacy shapes the indexer special-cases today, with proposed targets:

| Contract | Legacy topics | Proposed target |
|---|---|---|
| `agent-escrow` | `("FeesWithdrawn",)`, `("AgentEscrow", "AdminOverride")`, `("AdminUpdated",)` | `("agent_esc", "fees_withdrawn")`, `("agent_esc", "admin_override")`, `("agent_esc", "admin_updated")` |
| `kyc-attestation` | `("kyc_revoked", user, tier)`, `("kyc_batch_revoked",)`, `("AttestationRevoked",)`, `("BatchRevocationCompleted",)` | `("kyc", "revoked", user)` with tier in `data`, `("kyc", "batch_revoked")`, `("kyc", "attestation_revoked")`, `("kyc", "batch_revocation_completed")` |
| `savings-vault` | `("InterestRateUpdated",)` | `("savings", "interest_rate_updated")` |

Until a contract is migrated, its legacy topics remain the source of truth for the indexer. Migrating
a contract means changing its emitted topics, so it must also update `contracts/UPGRADING.md` and the
indexer's parsing in the same change.

### Admin rotation events

| Topic | Payload |
|---|---|
| `("admin_proposed",)` | `{ admin, new_admin, eta }` |
| `("admin_changed",)` | `{ old, new }` |
| `("admin_cancelled",)` | `{ admin, new_admin }` |

### `multisig-approval` events

Every state-changing function in `multisig-approval` emits exactly one event. Topics are
`(symbol, id)` where `id` is the transaction/proposal id (or signer address for weight changes).

| Topic | Payload |
|---|---|
| `("ms_proposed", tx_id)` | `{ proposer, amount, recipient, description, expires_at }` |
| `("ms_approved", tx_id)` | `{ approver, weight, total_approvals, quorum }` |
| `("ms_rejected", tx_id)` | `{ rejecter, weight, total_rejections, quorum }` |
| `("ms_cancelled", tx_id)` | `{ canceller }` |
| `("ms_expired", tx_id)` | `{ tx_id, expired_at }` |
| `("ms_executed", tx_id)` | `{ executor, amount, recipient }` |
| `("ms_quorum_proposed", id)` | `{ proposer, quorum, eta }` |
| `("ms_quorum_changed", id)` | `{ old_quorum, new_quorum }` |
| `("ms_weight_set", signer)` | `{ signer, old_weight, new_weight }` |

Signer-rotation events (`EvtSignerChangeProposed`, `EvtSignerChanged`, `EvtSignerChangeCancelled`)
are documented in `multisig-approval/src/lib.rs`.

### `loyalty-token` SEP-41 compliance

`loyalty-token` implements the SEP-41 fungible token interface (CAP-46-6). The compliance suite
lives in `contracts/loyalty-token/src/test_sep41.rs` and checks every function signature and
event shape against the spec.

Standard SEP-41 functions implemented:

| Function | Notes |
|---|---|
| `allowance(from, spender) -> i128` | Returns `0` once the allowance's `expiration_ledger` has passed |
| `approve(from, spender, amount, expiration_ledger)` | Rejects `expiration_ledger < current ledger` when `amount > 0` |
| `balance(id) -> i128` | |
| `transfer(from, to, amount)` | |
| `transfer_from(spender, from, to, amount)` | Reduces the allowance and emits the `approve` event |
| `burn(from, amount)` | |
| `burn_from(spender, from, amount)` | |
| `decimals() -> u32` | Read-only, no storage writes |
| `name() -> String` | Read-only, no storage writes |
| `symbol() -> String` | Read-only, no storage writes |

Standard event shapes:

| Event | Topics | Data |
|---|---|---|
| `approve` | `("approve", from, spender)` | `(amount, expiration_ledger)` |
| `transfer` | `("transfer", from, to)` | `amount` |
| `mint` | `("mint", admin, to)` | `amount` |
| `burn` | `("burn", from)` | `amount` |
| `clawback` | `("clawback", admin, from)` | `amount` |

Non-standard extensions (additive only — they do not change standard SEP-41 semantics):

- `increase_allowance(from, spender, delta, expiration_ledger)` and
  `decrease_allowance(from, spender, delta, expiration_ledger)` — convenience wrappers around
  `approve`; they enforce the same expiration rule and emit the same `approve` event.
- `snapshot_balance(id)` — read-only helper that returns the current balance without mutating
  state or emitting events.
- `redeem(user, tier_index)` — burns the user's tokens for a tiered fee discount and emits the
  standard `burn` event so indexers observe the supply change.

Intentional deviations from SEP-41: none. Any future deviation must be listed here with its
reason.

## Building

All contracts, the shared crates (`afripay-governance`, `afripay-types`) and `integration-tests`
are members of the `contracts/` workspace. Build, test and lint the whole workspace from
`contracts/`:

```bash
cd contracts
cargo build --workspace --release --target wasm32-unknown-unknown
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
```

A single crate can still be built on its own, e.g.:

```bash
cd contracts/escrow
cargo build --release --target wasm32-unknown-unknown
cargo test
```

## Deployment

The deploy script never passes a secret key on the command line. It signs with a
named Stellar CLI identity (`--source <identity>`).

### One-command deployment

`deploy.sh` deploys, initialises and wires **all nine contracts** in a single idempotent run.
It never passes a secret key on the command line — it signs with a named Stellar CLI identity
(`--source <identity>`).

```bash
# Testnet
SOROBAN_IDENTITY=afripay-testnet-deployer bash deploy.sh --network testnet

# Mainnet (explicit confirmation + audited WASM hash required)
EXPECTED_WASM_HASH=<sha256 of audited wasm> SOROBAN_IDENTITY=afripay-mainnet \
  bash deploy.sh --network mainnet --confirm-mainnet

# Preview what would happen without submitting any transaction
SOROBAN_IDENTITY=afripay-testnet-deployer bash deploy.sh --network testnet --dry-run
```

What a run does:

1. **Builds all WASM files once** (`cargo build --workspace --release --target wasm32-unknown-unknown`).
2. **Deploys in dependency order**, skipping any contract already deployed with the same WASM hash:
   1. `kyc-attestation`
   2. `fee-distributor`
   3. `dispute-resolution`
   4. `escrow` (needs `kyc-attestation` and `dispute-resolution`)
   5. `agent-escrow`
   6. `recurring-payments` (needs `fee-distributor`)
   7. `savings-vault` (needs `fee-distributor`)
   8. `loyalty-token` (needs `kyc-attestation`)
   9. `multisig-approval`
3. **Calls `initialize`** on each newly deployed contract with parameters from the
   network-specific config file: `contracts/config/testnet.json` or `contracts/config/mainnet.json`.
4. **Wires cross-contract addresses**: `set_kyc_contract`, `set_dispute_contract`,
   `set_fee_distributor`, `set_escrow_contract`.
5. **Writes `contracts/deployments/<network>.json`** containing, per contract, the contract id,
   the WASM hash and the git SHA of the deployed build. The backend reads this file (or the
   `.env` generated from it) instead of operators copying ids by hand.

Re-running the script without changes performs **no new deployments** — contracts whose
on-chain WASM hash already matches the local build are skipped.

The script exits non-zero on any failed step and prints which contract failed. `--dry-run`
prints the planned deploys, initialisations and wiring calls without submitting anything.

Public testnet/mainnet manifests under `contracts/deployments/` are committed (contract ids are
public); the generated `.deployed_ids.env` is not.

### Deployer identity setup

**Testnet** — create or import an identity once (the key is read from a prompt/stdin, not argv):

```bash
stellar keys generate afripay-testnet-deployer --network testnet --fund
# or: stellar keys add afripay-testnet-deployer --secret-key   (paste key at the prompt)
SOROBAN_IDENTITY=afripay-testnet-deployer bash deploy.sh --network testnet
```

`--fund` funds the deployer via friendbot. If you created the identity without `--fund`, fund it
explicitly before deploying:

```bash
curl "https://friendbot.stellar.org?addr=$(stellar keys address afripay-testnet-deployer)"
```

As a testnet-only convenience, `SOROBAN_SECRET_KEY` is still accepted: the script imports it
into an identity via stdin and unsets the variable before any deploy call.

**Mainnet** — an explicit identity is required (no env-secret fallback); a Ledger is recommended:

```bash
stellar keys add afripay-mainnet --ledger      # or another hardware-backed identity
EXPECTED_WASM_HASH=<sha256 of audited wasm> SOROBAN_IDENTITY=afripay-mainnet \
  bash deploy.sh --network mainnet --confirm-mainnet
```

The script exits non-zero (without writing `deployments/<network>.json` or `.deployed_ids.env`)
if the deploy fails, the returned contract ID is not a valid `C…` address, or the WASM hash does
not match `EXPECTED_WASM_HASH` (mandatory on mainnet).

### Integration tests

`integration-tests/` is a workspace member and registers all contracts in a single test `Env`,
exercising KYC → escrow → release → fee distributor → dispute, recurring payments with a fee,
and savings deposit/withdraw. Run it with the rest of the workspace:

```bash
cd contracts && cargo test --workspace
```

See [deploy.sh](./deploy.sh) for detailed deployment instructions and network configuration.

## Development

### Prerequisites
- Rust 1.70+
- Soroban CLI
- wasm32 target: `rustup target add wasm32-unknown-unknown`
- rustfmt and clippy: `rustup component add rustfmt clippy`

### Testing
```bash
cd contracts
cargo test --workspace
```

### Resource budgets (CPU / memory regression gate)

Each contract's `src/test_budget.rs` measures the CPU instructions and memory bytes of hot entry
points through the shared harness in `test-support/budget.rs` and compares them with
`contracts/budgets.json`. A call fails the test when it exceeds its baseline by more than
**10%** (`TOLERANCE_PCT`). Every measured row is printed as a table, and CI publishes that table
to the job summary.

Baseline entries are keyed `contract::entry_point`, with an optional `[scenario]` suffix for
large-state variants (for example `escrow::create_escrow[100 escrows]`).

**Behaviour in CI:** a measured name with no entry in `budgets.json` fails the run (`CI` is set),
so a new hot path cannot merge without a recorded baseline. Locally it only warns.

**Updating a baseline intentionally** (after a change that legitimately raises or lowers cost):

1. Confirm the increase is expected. The cost of a fee-bearing call is user-facing, so get review
   on the change before recording a higher number.
2. Re-record the measured values from the `contracts/` directory:
   ```bash
   cd contracts
   UPDATE_BUDGETS=1 cargo test budget_
   ```
   Only the names exercised by the run are rewritten. Other entries are preserved.
3. Review the diff of `budgets.json`, then commit it together with the code change and state
   the reason in the PR description.

Never edit `budgets.json` by hand to make a failing check pass. Re-recording is the only sanctioned
way to change a value.

### Formatting and linting

CI enforces both of these across the `contracts/` workspace (formatting style is set in
`rustfmt.toml`). Run them from the `contracts/` directory before pushing:

```bash
cd contracts
cargo fmt --all            # apply formatting
cargo fmt --all -- --check # verify formatting (what CI runs)
cargo clippy --workspace --all-targets -- -D warnings
```

`integration-tests/`, `afripay-governance` and `afripay-types` are workspace members, so the
commands above cover them too.

### Building for Production
```bash
cd contracts
cargo build --workspace --release --target wasm32-unknown-unknown
```

## Integration

The escrow contract is designed to integrate with the AfriPay backend to replace the centralized payment logic with trustless on-chain operations.

### Backend Integration Steps
1. Deploy the contract and save the contract ID
2. Update backend environment variables with `ESCROW_CONTRACT_ID` and `ESCROW_USDC_ADDRESS`
3. Modify payment controller to invoke contract functions instead of direct transfers
4. Listen for escrow events on Stellar for state synchronization

### Next Steps
1. Test on Stellar testnet
2. Get security audit from Soroban auditors
3. Deploy to mainnet
4. Gradual migration of escrow operations from backend to contract

## Resources

- [Soroban Docs](https://soroban.stellar.org)
- [Stellar Expert](https://stellar.expert)
- [USDC on Stellar](https://www.circle.com/usdc-on-stellar)

## License

See root LICENSE file.
