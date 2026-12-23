#![cfg(test)]
//! SC-215: resource-budget regression tests for multisig-approval hot paths.
//! Baselines live in `contracts/budgets.json`; see `contracts/README.md`.
extern crate std;

#[path = "../../test-support/budget.rs"]
mod budget;

use soroban_sdk::{testutils::Address as _, Address, Env, String, Vec};

use crate::{MultisigContract, MultisigContractClient};

const AMOUNT: i128 = 1_000_000;

/// Three equal-weight approvers with quorum 3, so one approval never reaches
/// quorum and the proposal stays pending for the measured call.
fn setup() -> (Env, MultisigContractClient<'static>, Vec<Address>) {
    let env = Env::default();
    env.mock_all_auths();
    budget::unlimited_setup(&env);
    let admin = Address::generate(&env);
    let mut approvers = Vec::new(&env);
    for _ in 0..3 {
        approvers.push_back(Address::generate(&env));
    }
    let contract_id = env.register(MultisigContract, ());
    let client = MultisigContractClient::new(&env, &contract_id);
    client.initialize(&admin, &approvers, &3);
    (env, client, approvers)
}

#[test]
fn budget_multisig_propose_transaction() {
    let (env, client, approvers) = setup();
    let proposer = approvers.get(0).unwrap();
    let recipient = Address::generate(&env);
    let description = String::from_str(&env, "monthly treasury transfer");
    budget::assert_budget(&env, "multisig-approval::propose_transaction", || {
        client.propose_transaction(&proposer, &description, &AMOUNT, &recipient)
    });
}

#[test]
fn budget_multisig_approve() {
    let (env, client, approvers) = setup();
    let recipient = Address::generate(&env);
    let description = String::from_str(&env, "monthly treasury transfer");
    let proposer = approvers.get(0).unwrap();
    let tx_id = client.propose_transaction(&proposer, &description, &AMOUNT, &recipient);
    let voter = approvers.get(1).unwrap();
    budget::assert_budget(&env, "multisig-approval::approve", || {
        client.approve(&voter, &tx_id)
    });
}
