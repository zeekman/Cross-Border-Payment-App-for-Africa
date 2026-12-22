# Contract Changelog

Per-contract release record for the nine Soroban contracts in this directory.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).
Breaking interface or event changes are marked **[BREAKING]**. The repo-level
[`../CHANGELOG.md`](../CHANGELOG.md) covers backend and frontend changes only.

Each release has its own section, titled `## <contract> v<CONTRACT_VERSION>`.
Every section records:

- **WASM SHA-256** — the hash of the optimized `.wasm` that was deployed or
  proposed. `deploy.sh` and `scripts/upgrade.sh` compare the hash they compute
  against this line and warn on a mismatch. `TBD` means no hash has been
  recorded yet.
- **`CONTRACT_VERSION`** — the value `get_contract_version` reports after
  `migrate`.
- **Interface / event changes** — breaking entry-point or event changes.
- **Migration** — what operators must do to move an existing deployment to
  this version. See [`UPGRADING.md`](UPGRADING.md) for the upgrade procedure.

Heading names must match `<contract> v<version>` exactly, because the scripts
look them up by that string.

---

## escrow v4

- **WASM SHA-256:** `TBD`
- **Released:** not recorded

### Changed

- **[BREAKING]** The instant `upgrade` entry point is replaced by the
  timelocked `propose_upgrade` / `execute_upgrade` / `cancel_upgrade` flow
  (SC-172 / SC-173).

### Migration

- Storage key `ContractVersion` is unchanged, so v3 deployments read correctly.
- Run `upgrade.sh execute escrow`, which runs `migrate` in the same run. Never
  run `execute_upgrade` without `migrate`.

---

## agent-escrow v3

- **WASM SHA-256:** `TBD`
- **Released:** not recorded

### Changed

- **[BREAKING]** Upgradeable via the timelocked governance flow (SC-172 / SC-173).

### Migration

- Existing deployments that predate the upgrade entry point must be redeployed
  once. Funds are migrated manually.
- `UPGRADING.md` lists this contract at version 1, but the code declares
  `CONTRACT_VERSION = 3`. Reconcile the two before recording the hash.

---

## dispute-resolution v1

- **WASM SHA-256:** `TBD`
- **Released:** not recorded

### Changed

- **[BREAKING]** First upgradeable version (SC-172 / SC-173). No upgrade entry
  point existed before this release.

### Migration

- Redeploy the contract once. State is not carried over automatically.
- While paused, `open_dispute` and `open_escrow_dispute` revert. Escrow's
  `dispute_escrow` also reverts atomically.

---

## fee-distributor v1

- **WASM SHA-256:** `TBD`
- **Released:** not recorded

### Changed

- **[BREAKING]** First upgradeable version (SC-172 / SC-173). No upgrade entry
  point existed before this release.

### Migration

- Redeploy the contract once. State is not carried over automatically.
- Uses its existing `pause`.

---

## kyc-attestation v1

- **WASM SHA-256:** `TBD`
- **Released:** not recorded

### Changed

- **[BREAKING]** First upgradeable version (SC-172 / SC-173). No upgrade entry
  point existed before this release.

### Migration

- Redeploy the contract once.
- Attestations must be re-issued on the new deployment.

---

## loyalty-token v1

- **WASM SHA-256:** `TBD`
- **Released:** not recorded

### Changed

- **[BREAKING]** First upgradeable version (SC-172 / SC-173). No upgrade entry
  point existed before this release.

### Migration

- Redeploy the contract once.
- Balances must be snapshotted and re-minted on the new deployment.

---

## multisig-approval v1

- **WASM SHA-256:** `TBD`
- **Released:** not recorded

### Changed

- **[BREAKING]** First upgradeable version (SC-172 / SC-173). No upgrade entry
  point existed before this release.

### Migration

- Redeploy the contract once.
- The admin is read from instance storage. Governance keys live in persistent
  storage.

---

## recurring-payments v1

- **WASM SHA-256:** `TBD`
- **Released:** not recorded

### Changed

- **[BREAKING]** First upgradeable version (SC-172 / SC-173). No upgrade entry
  point existed before this release.

### Migration

- Redeploy the contract once.
- Uses its existing `pause`.

---

## savings-vault v1

- **WASM SHA-256:** `TBD`
- **Released:** not recorded

### Changed

- **[BREAKING]** First upgradeable version (SC-172 / SC-173). No upgrade entry
  point existed before this release.

### Migration

- Redeploy the contract once.
- Pause blocks `deposit` only. `withdraw` and the emergency paths stay open.
