//! Upgrade governance (SC-172 / SC-173 / SC-174 / SC-190).
//!
//! WASM upgrades are timelocked on-chain: the admin proposes a new WASM hash,
//! which can only be executed after `UPGRADE_TIMELOCK_SECS`, giving users an
//! exit window. Proposals can be cancelled. `migrate` bumps the stored
//! contract version after an upgrade.
//!
//! Admin rotation is two-step and timelocked: the current admin proposes a new
//! admin, and the new admin must accept after `ADMIN_ROTATION_DELAY`. This
//! prevents a lost or compromised admin key from being permanent.
//!
//! **Recommendation:** the admin should be a multisig account or the
//! `multisig-approval` contract, so no single key can rotate or use admin
//! privileges unilaterally.
use crate::{DataKey, AgentEscrowContract};
use soroban_sdk::{contractimpl, contracttype, Address, BytesN, Env, Symbol};
//! Upgrade governance (SC-172 / SC-173 / SC-174 / SC-184 / SC-185).
//!
//! The implementation lives in the shared `afripay-governance` crate; this
//! module only wires the contract's storage layout into it.
use crate::{AgentEscrowContract, DataKey};
use afripay_governance::AdminStore;
use soroban_sdk::Env;

/// Semantic version of this contract. Bumped on every upgrade.
pub const CONTRACT_VERSION: u32 = 3;

/// Minimum delay between proposing and executing an upgrade (48 hours).
pub const UPGRADE_TIMELOCK_SECS: u64 = 48 * 60 * 60;

/// Number of ledgers to extend instance storage TTL by (~30 days at 5s/ledger).
pub const INSTANCE_BUMP_AMOUNT: u32 = 30 * 24 * 60 * 12;
/// Extend instance storage when its remaining TTL drops below ~7 days.
pub const INSTANCE_LIFETIME_THRESHOLD: u32 = 7 * 24 * 60 * 12;
/// Number of ledgers to extend persistent storage TTL by (~30 days at 5s/ledger).
pub const PERSISTENT_BUMP_AMOUNT: u32 = 30 * 24 * 60 * 12;
/// Extend persistent storage when its remaining TTL drops below ~7 days.
pub const PERSISTENT_LIFETIME_THRESHOLD: u32 = 7 * 24 * 60 * 12;
/// Minimum delay between proposing and accepting an admin rotation (24 hours).
pub const ADMIN_ROTATION_DELAY: u64 = 24 * 60 * 60;

/// Encodes identically to a `DataKey` variant of the same name, so existing
/// `ContractVersion` entries remain readable.
#[contracttype]
pub enum GovKey {
    ContractVersion,
    PendingUpgrade,
    Paused,
    PendingAdmin,
}

#[derive(Clone, Debug, PartialEq)]
#[contracttype]
pub struct PendingUpgrade {
    pub new_wasm_hash: BytesN<32>,
    pub eta: u64,
}

/// Extend the TTL of instance storage so governance config stays live.
pub(crate) fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
}

/// Extend the TTL of a persistent governance key.
pub(crate) fn bump_persistent(env: &Env, key: &GovKey) {
    env.storage().persistent().extend_ttl(
        key,
        PERSISTENT_LIFETIME_THRESHOLD,
        PERSISTENT_BUMP_AMOUNT,
    );
#[derive(Clone, Debug, PartialEq)]
#[contracttype]
pub struct PendingAdmin {
    pub new_admin: Address,
    pub eta: u64,
}

#[derive(Clone, Debug, PartialEq)]
#[contracttype]
pub struct AdminProposed {
    pub admin: Address,
    pub new_admin: Address,
    pub eta: u64,
}

#[derive(Clone, Debug, PartialEq)]
#[contracttype]
pub struct AdminChanged {
    pub old_admin: Address,
    pub new_admin: Address,
}

#[derive(Clone, Debug, PartialEq)]
#[contracttype]
pub struct AdminCancelled {
    pub admin: Address,
    pub new_admin: Address,
}

pub(crate) fn require_gov_admin(env: &Env, admin: &Address, msg: &str) {
    bump_instance(env);
    bump_persistent(env, &GovKey::Admin);
    admin.require_auth();
    let stored: Address = env
        .storage()
        .persistent()
        .get(&DataKey::Admin)
        .expect("Contract not initialized");
    if admin != &stored {
        panic!("{}", msg);
    }
}

pub(crate) fn paused(env: &Env) -> bool {
    bump_instance(env);
    bump_persistent(env, &GovKey::Paused);
    env.storage().persistent().get(&GovKey::Paused).unwrap_or(false)
}

pub(crate) fn require_not_paused(env: &Env) {
    if paused(env) {
        soroban_sdk::panic_with_error!(env, afripay_governance::GovernanceError::ContractPaused);
    }
}

#[contractimpl]
impl AgentEscrowContract {
    /// Schedule a WASM upgrade. Executable after `UPGRADE_TIMELOCK_SECS`.
    /// Returns the earliest execution timestamp (eta).
    pub fn propose_upgrade(env: Env, admin: Address, new_wasm_hash: BytesN<32>) -> u64 {
        require_gov_admin(&env, &admin, "Only admin can upgrade the contract");
        let eta = env.ledger().timestamp() + UPGRADE_TIMELOCK_SECS;
        let pending = PendingUpgrade { new_wasm_hash: new_wasm_hash.clone(), eta };
        env.storage().persistent().set(&GovKey::PendingUpgrade, &pending);
        bump_persistent(&env, &GovKey::PendingUpgrade);
        env.events()
            .publish((Symbol::new(&env, "UpgradeProposed"),), (new_wasm_hash, eta));
        eta
    }

    /// Alias of `propose_upgrade` — upgrades are never applied instantly.
    pub fn upgrade(env: Env, admin: Address, new_wasm_hash: BytesN<32>) -> u64 {
        Self::propose_upgrade(env, admin, new_wasm_hash)
    }

    pub fn cancel_upgrade(env: Env, admin: Address) {
        require_gov_admin(&env, &admin, "Only admin can upgrade the contract");
        bump_persistent(&env, &GovKey::PendingUpgrade);
        let pending: PendingUpgrade = env
            .storage()
            .persistent()
            .get(&GovKey::PendingUpgrade)
            .expect("No pending upgrade");
        env.storage().persistent().remove(&GovKey::PendingUpgrade);
        env.events()
            .publish((Symbol::new(&env, "UpgradeCancelled"),), pending.new_wasm_hash);
    }

    /// Apply the pending upgrade once its timelock has expired.
    ///
    /// Upgrades are **irreversible on-chain**; test on testnet first.
    pub fn execute_upgrade(env: Env, admin: Address) {
        require_gov_admin(&env, &admin, "Only admin can upgrade the contract");
        bump_persistent(&env, &GovKey::PendingUpgrade);
        let pending: PendingUpgrade = env
            .storage()
            .persistent()
            .get(&GovKey::PendingUpgrade)
            .expect("No pending upgrade");
        if env.ledger().timestamp() < pending.eta {
            panic!("Upgrade timelock has not expired");
        }
        env.storage().persistent().remove(&GovKey::PendingUpgrade);
        env.deployer()
            .update_current_contract_wasm(pending.new_wasm_hash.clone());
        // The new WASM only takes effect after this invocation ends, so the
        // version constant here belongs to the *old* binary. Emit the hash
        // alone; the version is reported by `migrate` in the new code.
        env.events()
            .publish((Symbol::new(&env, "Upgraded"),), pending.new_wasm_hash);
    }

    pub fn get_pending_upgrade(env: Env) -> Option<PendingUpgrade> {
        bump_instance(&env);
        bump_persistent(&env, &GovKey::PendingUpgrade);
        env.storage().persistent().get(&GovKey::PendingUpgrade)
    }

    /// Run storage migrations for the current WASM. Idempotent: each
    /// intermediate step runs exactly once, so a v1 -> v3 jump applies both
    /// the v1->v2 and v2->v3 steps.
    pub fn migrate(env: Env, admin: Address) {
        require_gov_admin(&env, &admin, "Only admin can perform this action");
        bump_persistent(&env, &GovKey::ContractVersion);
        let from_version: u32 = env
            .storage()
            .persistent()
            .get(&GovKey::ContractVersion)
            .unwrap_or(0);
        let mut current = from_version;
        while current < CONTRACT_VERSION {
            match current {
                1 => migrate_v1_to_v2(&env),
                2 => migrate_v2_to_v3(&env),
                _ => {}
            }
            current += 1;
            env.storage()
                .persistent()
                .set(&GovKey::ContractVersion, &current);
            bump_persistent(&env, &GovKey::ContractVersion);
        }
        if current > from_version {
            env.events().publish(
                (Symbol::new(&env, "Migrated"),),
                (from_version, current),
            );
        }
    }

    pub fn get_contract_version(env: Env) -> u32 {
        bump_instance(&env);
        bump_persistent(&env, &GovKey::ContractVersion);
impl AdminStore for AgentEscrowContract {
    fn admin(env: &Env) -> soroban_sdk::Address {
        env.storage()
            .persistent()
            .get(&DataKey::Admin)
            .expect("Contract not initialized")
    }

    /// Propose a new admin. The rotation only completes once the new admin
    /// accepts after `ADMIN_ROTATION_DELAY`. Returns the earliest acceptance
    /// timestamp (eta).
    pub fn propose_admin(env: Env, admin: Address, new_admin: Address) -> u64 {
        require_gov_admin(&env, &admin, "Only admin can perform this action");
        env.storage().persistent().set(&GovKey::Paused, &true);
        bump_persistent(&env, &GovKey::Paused);
        env.events().publish((Symbol::new(&env, "Paused"),), admin);
        let eta = env.ledger().timestamp() + ADMIN_ROTATION_DELAY;
        let pending = PendingAdmin { new_admin: new_admin.clone(), eta };
        env.storage().persistent().set(&GovKey::PendingAdmin, &pending);
        env.events().publish(
            (Symbol::new(&env, "AdminProposed"),),
            AdminProposed { admin, new_admin, eta },
        );
        eta
    }

    /// Accept a pending admin rotation. Requires the new admin's signature and
    /// that the rotation delay has elapsed.
    pub fn accept_admin(env: Env, new_admin: Address) {
        new_admin.require_auth();
        let pending: PendingAdmin = env
            .storage()
            .persistent()
            .get(&GovKey::PendingAdmin)
            .expect("No pending admin");
        if pending.new_admin != new_admin {
            panic!("Only the proposed admin can accept");
        }
        if env.ledger().timestamp() < pending.eta {
            panic!("Admin rotation delay has not expired");
        }
        let old_admin: Address = env
            .storage()
            .persistent()
            .get(&DataKey::Admin)
            .expect("Contract not initialized");
        env.storage().persistent().set(&DataKey::Admin, &new_admin);
        env.storage().persistent().remove(&GovKey::PendingAdmin);
        env.events().publish(
            (Symbol::new(&env, "AdminChanged"),),
            AdminChanged { old_admin, new_admin },
        );
    }

    /// Cancel a pending admin rotation.
    pub fn cancel_admin_proposal(env: Env, admin: Address) {
        require_gov_admin(&env, &admin, "Only admin can perform this action");
        env.storage().persistent().set(&GovKey::Paused, &false);
        bump_persistent(&env, &GovKey::Paused);
        env.events().publish((Symbol::new(&env, "Unpaused"),), admin);
        let pending: PendingAdmin = env
            .storage()
            .persistent()
            .get(&GovKey::PendingAdmin)
            .expect("No pending admin");
        env.storage().persistent().remove(&GovKey::PendingAdmin);
        env.events().publish(
            (Symbol::new(&env, "AdminCancelled"),),
            AdminCancelled { admin, new_admin: pending.new_admin },
        );
    }

    pub fn get_pending_admin(env: Env) -> Option<PendingAdmin> {
        env.storage().persistent().get(&GovKey::PendingAdmin)
    }
}

/// v1 -> v2 migration step. No-op today; kept so the step runs exactly once.
fn migrate_v1_to_v2(_env: &Env) {}

/// v2 -> v3 migration step. No-op today; kept so the step runs exactly once.
fn migrate_v2_to_v3(_env: &Env) {}
afripay_governance::governance_impl!(AgentEscrowContract, CONTRACT_VERSION);
