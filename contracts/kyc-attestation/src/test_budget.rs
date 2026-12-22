#![cfg(test)]
//! SC-215: resource-budget regression tests for kyc-attestation hot paths.
//! Baselines live in `contracts/budgets.json`; see `contracts/README.md`.
extern crate std;

#[path = "../../test-support/budget.rs"]
mod budget;

use soroban_sdk::{testutils::{Address as _, Ledger}, Address, Bytes, Env};

use crate::{KycAttestationContract, KycAttestationContractClient, KycTier};

fn setup() -> (Env, KycAttestationContractClient<'static>, Address) {
    let env = Env::default();
    env.mock_all_auths();
    budget::unlimited_setup(&env);
    // The contract treats timestamp 0 as "never revoked"; start somewhere realistic.
    env.ledger().set_timestamp(1_700_000_000);
    let contract_id = env.register(KycAttestationContract, ());
    let client = KycAttestationContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    client.initialize(&admin);
    (env, client, admin)
}

fn kyc_hash(env: &Env) -> Bytes {
    Bytes::from_array(env, &[0xabu8; 32])
}

#[test]
fn budget_kyc_attest() {
    let (env, client, admin) = setup();
    let user = Address::generate(&env);
    budget::assert_budget(&env, "kyc-attestation::attest", || {
        client.attest(&admin, &user, &KycTier::Basic, &kyc_hash(&env), &0)
    });
}

#[test]
fn budget_kyc_revoke() {
    let (env, client, admin) = setup();
    let user = Address::generate(&env);
    client.attest(&admin, &user, &KycTier::Basic, &kyc_hash(&env), &0);
    budget::assert_budget(&env, "kyc-attestation::revoke", || {
        client.revoke(&admin, &user, &KycTier::Basic)
    });
}
