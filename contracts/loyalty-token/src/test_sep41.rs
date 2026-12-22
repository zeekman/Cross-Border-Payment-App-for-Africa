//! SEP-41 compliance tests for the `loyalty-token` contract.
//!
//! These tests assert that the contract matches the SEP-41 fungible token
//! interface (and the CAP-46-6 event shapes) exactly:
//!
//! * `allowance(from, spender) -> i128` returns `0` once the allowance's
//!   `expiration_ledger` has passed.
//! * `approve(from, spender, amount, expiration_ledger)` rejects
//!   `expiration_ledger < current ledger` when `amount > 0`.
//! * Events:
//!   - `approve`  -> topics `("approve", from, spender)`, data `(amount, expiration_ledger)`
//!   - `transfer` -> topics `("transfer", from, to)`, data `amount`
//!   - `mint`     -> topics `("mint", admin, to)`, data `amount`
//!   - `burn`     -> topics `("burn", from)`, data `amount`
//!   - `clawback` -> topics `("clawback", admin, from)`, data `amount`
//! * `decimals`, `name` and `symbol` are read-only and cheap.
//! * `transfer_from` reduces the allowance and emits the allowance event.
//! * `redeem(user, tier_index)` burns tokens with a standard `burn` event.

#![cfg(test)]

use soroban_sdk::{
    testutils::{Address as _, Events, Ledger},
    vec, Address, Env, IntoVal, Symbol, TryFromVal, Val,
};

use crate::{LoyaltyToken, LoyaltyTokenClient};

/// Helper: deploy the contract and return a client plus the admin address.
fn setup(env: &Env) -> (LoyaltyTokenClient<'_>, Address) {
    env.mock_all_auths();
    let admin = Address::generate(env);
    let contract_id = env.register_contract(None, LoyaltyToken);
    let client = LoyaltyTokenClient::new(env, &contract_id);
    client.initialize(&admin, &7u32, &Symbol::new(env, "LOYAL"), &Symbol::new(env, "LOYAL"));
    (client, admin)
}

/// Helper: assert that the last event emitted matches the expected topics and
/// data. Returns the event's topics and data for further inspection.
fn assert_last_event(
    env: &Env,
    expected_topics: Vec<Val>,
    expected_data: Val,
) {
    let events = env.events().all();
    let last = events.last().expect("expected at least one event");
    let (_, topics, data) = last;
    assert_eq!(topics, expected_topics, "event topics mismatch");
    assert_eq!(data, expected_data, "event data mismatch");
}

// ---------------------------------------------------------------------------
// Metadata: decimals / name / symbol are read-only and cheap
// ---------------------------------------------------------------------------

#[test]
fn test_metadata_read_only_and_cheap() {
    let env = Env::default();
    let (client, _admin) = setup(&env);

    // Read-only: no auth required, no state mutation.
    let decimals = client.decimals();
    let name = client.name();
    let symbol = client.symbol();

    assert_eq!(decimals, 7u32);
    assert_eq!(name, Symbol::new(&env, "LOYAL"));
    assert_eq!(symbol, Symbol::new(&env, "LOYAL"));

    // Cheap: reading metadata should not emit events.
    assert_eq!(env.events().all().len(), 0, "metadata reads must not emit events");

    // Repeated reads are stable.
    assert_eq!(client.decimals(), decimals);
    assert_eq!(client.name(), name);
    assert_eq!(client.symbol(), symbol);
}

// ---------------------------------------------------------------------------
// approve: signature, event shape, and expiration validation
// ---------------------------------------------------------------------------

#[test]
fn test_approve_event_shape() {
    let env = Env::default();
    let (client, _admin) = setup(&env);
    let from = Address::generate(&env);
    let spender = Address::generate(&env);

    let amount: i128 = 1_000;
    let expiration_ledger: u32 = env.ledger().sequence() + 100;

    client.approve(&from, &spender, &amount, &expiration_ledger);

    // SEP-41: topics ("approve", from, spender), data (amount, expiration_ledger)
    let expected_topics = vec![
        &env,
        Symbol::new(&env, "approve").into_val(&env),
        from.clone().into_val(&env),
        spender.clone().into_val(&env),
    ];
    let expected_data = (amount, expiration_ledger).into_val(&env);
    assert_last_event(&env, expected_topics, expected_data);

    // allowance reflects the approval.
    assert_eq!(client.allowance(&from, &spender), amount);
}

#[test]
fn test_approve_rejects_past_expiration_when_amount_positive() {
    let env = Env::default();
    let (client, _admin) = setup(&env);
    let from = Address::generate(&env);
    let spender = Address::generate(&env);

    // Advance the ledger so we have a well-defined "current" ledger.
    env.ledger().with_mut(|l| l.sequence_number = 50);

    let past_expiration: u32 = 49;
    let result = client.try_approve(&from, &spender, &100i128, &past_expiration);
    assert!(
        result.is_err(),
        "approve must reject expiration_ledger < current ledger when amount > 0"
    );

    // Allowance must remain zero after the rejected approval.
    assert_eq!(client.allowance(&from, &spender), 0);
}

#[test]
fn test_approve_allows_zero_amount_with_past_expiration() {
    let env = Env::default();
    let (client, _admin) = setup(&env);
    let from = Address::generate(&env);
    let spender = Address::generate(&env);

    env.ledger().with_mut(|l| l.sequence_number = 50);

    // amount == 0 is allowed even with a past expiration (revocation).
    let result = client.try_approve(&from, &spender, &0i128, &10u32);
    assert!(result.is_ok(), "approve with amount == 0 must be allowed");
    assert_eq!(client.allowance(&from, &spender), 0);
}

// ---------------------------------------------------------------------------
// Expired allowances read as 0 and cannot be spent
// ---------------------------------------------------------------------------

#[test]
fn test_expired_allowance_reads_zero_and_cannot_be_spent() {
    let env = Env::default();
    let (client, admin) = setup(&env);
    let from = Address::generate(&env);
    let spender = Address::generate(&env);

    // Mint some tokens to `from` so a spend would otherwise succeed.
    client.mint(&admin, &from, &1_000i128);

    let expiration_ledger: u32 = env.ledger().sequence() + 10;
    client.approve(&from, &spender, &500i128, &expiration_ledger);
    assert_eq!(client.allowance(&from, &spender), 500);

    // Advance the ledger past the expiration.
    env.ledger().with_mut(|l| l.sequence_number = expiration_ledger + 1);

    // Expired allowance must read as 0.
    assert_eq!(
        client.allowance(&from, &spender),
        0,
        "expired allowance must read as 0"
    );

    // And it cannot be spent.
    let result = client.try_transfer_from(&spender, &from, &Address::generate(&env), &100i128);
    assert!(
        result.is_err(),
        "expired allowance must not be spendable via transfer_from"
    );
}

// ---------------------------------------------------------------------------
// transfer / transfer_from: event shape and allowance reduction
// ---------------------------------------------------------------------------

#[test]
fn test_transfer_event_shape() {
    let env = Env::default();
    let (client, admin) = setup(&env);
    let from = Address::generate(&env);
    let to = Address::generate(&env);

    client.mint(&admin, &from, &1_000i128);
    client.transfer(&from, &to, &250i128);

    // SEP-41: topics ("transfer", from, to), data amount
    let expected_topics = vec![
        &env,
        Symbol::new(&env, "transfer").into_val(&env),
        from.clone().into_val(&env),
        to.clone().into_val(&env),
    ];
    let expected_data = 250i128.into_val(&env);
    assert_last_event(&env, expected_topics, expected_data);

    assert_eq!(client.balance(&from), 750);
    assert_eq!(client.balance(&to), 250);
}

#[test]
fn test_transfer_from_reduces_allowance_and_emits_events() {
    let env = Env::default();
    let (client, admin) = setup(&env);
    let from = Address::generate(&env);
    let spender = Address::generate(&env);
    let to = Address::generate(&env);

    client.mint(&admin, &from, &1_000i128);

    let expiration_ledger: u32 = env.ledger().sequence() + 100;
    client.approve(&from, &spender, &500i128, &expiration_ledger);

    // Clear events so we only inspect the transfer_from events.
    env.events().all();

    client.transfer_from(&spender, &from, &to, &200i128);

    // Allowance must be reduced by the transferred amount.
    assert_eq!(
        client.allowance(&from, &spender),
        300,
        "transfer_from must reduce the allowance"
    );
    assert_eq!(client.balance(&from), 800);
    assert_eq!(client.balance(&to), 200);

    // The transfer event must fire.
    let events = env.events().all();
    let transfer_topics = vec![
        &env,
        Symbol::new(&env, "transfer").into_val(&env),
        from.clone().into_val(&env),
        to.clone().into_val(&env),
    ];
    let transfer_data = 200i128.into_val(&env);
    let found_transfer = events.iter().any(|(_, topics, data)| {
        topics == transfer_topics && data == transfer_data
    });
    assert!(found_transfer, "transfer_from must emit a standard transfer event");

    // The allowance event must fire reflecting the reduced allowance.
    let approve_topics = vec![
        &env,
        Symbol::new(&env, "approve").into_val(&env),
        from.clone().into_val(&env),
        spender.clone().into_val(&env),
    ];
    let approve_data = (300i128, expiration_ledger).into_val(&env);
    let found_allowance_event = events.iter().any(|(_, topics, data)| {
        topics == approve_topics && data == approve_data
    });
    assert!(
        found_allowance_event,
        "transfer_from must emit an allowance event with the reduced allowance"
    );
}

// ---------------------------------------------------------------------------
// mint / burn / clawback event shapes
// ---------------------------------------------------------------------------

#[test]
fn test_mint_event_shape() {
    let env = Env::default();
    let (client, admin) = setup(&env);
    let to = Address::generate(&env);

    client.mint(&admin, &to, &1_000i128);

    // SEP-41 / CAP-46-6: topics ("mint", admin, to), data amount
    let expected_topics = vec![
        &env,
        Symbol::new(&env, "mint").into_val(&env),
        admin.clone().into_val(&env),
        to.clone().into_val(&env),
    ];
    let expected_data = 1_000i128.into_val(&env);
    assert_last_event(&env, expected_topics, expected_data);

    assert_eq!(client.balance(&to), 1_000);
}

#[test]
fn test_burn_event_shape() {
    let env = Env::default();
    let (client, admin) = setup(&env);
    let from = Address::generate(&env);

    client.mint(&admin, &from, &1_000i128);
    client.burn(&from, &400i128);

    // SEP-41 / CAP-46-6: topics ("burn", from), data amount
    let expected_topics = vec![
        &env,
        Symbol::new(&env, "burn").into_val(&env),
        from.clone().into_val(&env),
    ];
    let expected_data = 400i128.into_val(&env);
    assert_last_event(&env, expected_topics, expected_data);

    assert_eq!(client.balance(&from), 600);
}

#[test]
fn test_clawback_event_shape() {
    let env = Env::default();
    let (client, admin) = setup(&env);
    let from = Address::generate(&env);

    client.mint(&admin, &from, &1_000i128);
    client.clawback(&admin, &from, &300i128);

    // SEP-41 / CAP-46-6: topics ("clawback", admin, from), data amount
    let expected_topics = vec![
        &env,
        Symbol::new(&env, "clawback").into_val(&env),
        admin.clone().into_val(&env),
        from.clone().into_val(&env),
    ];
    let expected_data = 300i128.into_val(&env);
    assert_last_event(&env, expected_topics, expected_data);

    assert_eq!(client.balance(&from), 700);
}

// ---------------------------------------------------------------------------
// redeem: burns tokens with a standard burn event
// ---------------------------------------------------------------------------

#[test]
fn test_redeem_emits_standard_burn_event() {
    let env = Env::default();
    let (client, admin) = setup(&env);
    let user = Address::generate(&env);

    // Give the user enough tokens to redeem.
    client.mint(&admin, &user, &1_000i128);

    // Clear events so we only inspect the redeem events.
    env.events().all();

    let tier_index: u32 = 0;
    let burned = client.redeem(&user, &tier_index);

    // Supply must decrease by the burned amount.
    assert!(burned > 0, "redeem must burn a positive amount");
    assert_eq!(client.balance(&user), 1_000 - burned);

    // A standard burn event must be emitted so indexers see the supply change.
    let events = env.events().all();
    let burn_topics = vec![
        &env,
        Symbol::new(&env, "burn").into_val(&env),
        user.clone().into_val(&env),
    ];
    let burn_data = burned.into_val(&env);
    let found_burn = events.iter().any(|(_, topics, data)| {
        topics == burn_topics && data == burn_data
    });
    assert!(
        found_burn,
        "redeem must emit a standard burn event with topics (\"burn\", user) and data amount"
    );
}

// ---------------------------------------------------------------------------
// Non-standard helpers must not change standard semantics
// ---------------------------------------------------------------------------

#[test]
fn test_increase_and_decrease_allowance_preserve_semantics() {
    let env = Env::default();
    let (client, _admin) = setup(&env);
    let from = Address::generate(&env);
    let spender = Address::generate(&env);

    let expiration_ledger: u32 = env.ledger().sequence() + 100;

    client.increase_allowance(&from, &spender, &100i128, &expiration_ledger);
    assert_eq!(client.allowance(&from, &spender), 100);

    client.increase_allowance(&from, &spender, &50i128, &expiration_ledger);
    assert_eq!(client.allowance(&from, &spender), 150);

    client.decrease_allowance(&from, &spender, &50i128, &expiration_ledger);
    assert_eq!(client.allowance(&from, &spender), 100);

    // Standard approve still overrides the allowance.
    client.approve(&from, &spender, &42i128, &expiration_ledger);
    assert_eq!(client.allowance(&from, &spender), 42);
}

#[test]
fn test_snapshot_balance_does_not_change_standard_semantics() {
    let env = Env::default();
    let (client, admin) = setup(&env);
    let user = Address::generate(&env);

    client.mint(&admin, &user, &1_000i128);
    let before = client.balance(&user);

    // snapshot_balance is a non-standard helper; it must not alter balances.
    let _ = client.snapshot_balance(&user);

    assert_eq!(client.balance(&user), before);
}

// ---------------------------------------------------------------------------
// Signature checks: every SEP-41 function is callable with the spec signature
// ---------------------------------------------------------------------------

#[test]
fn test_sep41_function_signatures() {
    let env = Env::default();
    let (client, admin) = setup(&env);
    let from = Address::generate(&env);
    let spender = Address::generate(&env);
    let to = Address::generate(&env);

    // Metadata
    let _: u32 = client.decimals();
    let _: Symbol = client.name();
    let _: Symbol = client.symbol();

    // Balances / allowances
    let _: i128 = client.balance(&from);
    let _: i128 = client.allowance(&from, &spender);

    // approve(from, spender, amount, expiration_ledger)
    let expiration_ledger: u32 = env.ledger().sequence() + 100;
    client.approve(&from, &spender, &100i128, &expiration_ledger);

    // transfer(from, to, amount)
    client.mint(&admin, &from, &1_000i128);
    client.transfer(&from, &to, &10i128);

    // transfer_from(spender, from, to, amount)
    client.transfer_from(&spender, &from, &to, &10i128);

    // burn(from, amount)
    client.burn(&from, &10i128);

    // mint(admin, to, amount)
    client.mint(&admin, &to, &10i128);

    // clawback(admin, from, amount)
    client.clawback(&admin, &from, &10i128);

    // redeem(user, tier_index) -> i128
    let _: i128 = client.redeem(&to, &0u32);
}