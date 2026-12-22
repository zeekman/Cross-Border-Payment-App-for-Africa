#![cfg(test)]

use soroban_sdk::{
    testutils::{Address as _, Events, Ledger, MockAuth, MockAuthInvoke},
    token::{Client as TokenClient, StellarAssetClient},
    Address, BytesN, Env, IntoVal, String,
};

use crate::{DisputeResolutionContract, DisputeResolutionContractClient, DisputeStatus};

const DEFAULT_FILING_FEE: i128 = 50_000000;

// ── Helpers ───────────────────────────────────────────────────────────────────

fn setup() -> (
    Env,
    DisputeResolutionContractClient<'static>,
    Address, // admin
    Address, // arbitrator
    Address, // usdc_id
    Address, // super_arbitrator
) {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(DisputeResolutionContract, ());
    let client = DisputeResolutionContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let arbitrator = Address::generate(&env);
    let super_arbitrator = Address::generate(&env);
    let usdc_id = env
        .register_stellar_asset_contract(admin.clone());
    client.initialize(&admin, &arbitrator, &usdc_id, &256u32, &super_arbitrator);
    (env, client, admin, arbitrator, usdc_id, super_arbitrator)
}

fn mint(env: &Env, usdc_id: &Address, to: &Address, amount: i128) {
    StellarAssetClient::new(env, usdc_id).mint(to, &amount);
}

/// Open a dispute and return (sender, recipient, dispute_id).
fn open(
    env: &Env,
    client: &DisputeResolutionContractClient,
    usdc_id: &Address,
    amount: i128,
) -> (Address, Address, u64) {
    let sender = Address::generate(env);
    let recipient = Address::generate(env);
    mint(env, usdc_id, &sender, amount + DEFAULT_FILING_FEE);
    let id = client.open_dispute(&sender, &sender, &recipient, &amount);
    (sender, recipient, id)
}

// ── initialize ────────────────────────────────────────────────────────────────

#[test]
fn test_initialize_succeeds() {
    let (_, client, _, _, _, _) = setup();
    let _ = client;
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")]
fn test_double_initialize_panics() {
    let (env, client, admin, arbitrator, usdc_id, super_arbitrator) = setup();
    client.initialize(&admin, &arbitrator, &usdc_id, &256u32, &super_arbitrator);
}

#[test]
#[should_panic]
fn test_initialize_requires_admin_auth() {
    let env = Env::default();
    let contract_id = env.register(DisputeResolutionContract, ());
    let client = DisputeResolutionContractClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let arbitrator = Address::generate(&env);
    let super_arbitrator = Address::generate(&env);
    let usdc_id = env.register_stellar_asset_contract(admin.clone());

    // A non-admin caller cannot produce the admin's signature, so the
    // `admin.require_auth()` inside `initialize` must reject the call.
    let impostor = Address::generate(&env);
    env.mock_auths(&[MockAuth {
        address: &impostor,
        invoke: &MockAuthInvoke {
            contract: &contract_id,
            fn_name: "initialize",
            args: (&admin, &arbitrator, &usdc_id, 256u32, &super_arbitrator).into_val(&env),
            sub_invokes: &[],
        },
    }]);
    client.initialize(&admin, &arbitrator, &usdc_id, &256u32, &super_arbitrator);
}

#[test]
fn test_initialize_emits_event() {
    let (env, client, admin, _, _, _) = setup();
    let _ = client;
    let events = env.events().all();
    let found = events.iter().any(|(_, topics, _)| {
        topics
            .get(0)
            .map(|t| {
                let sym: Result<soroban_sdk::Symbol, _> = t.try_into_val(&env);
                matches!(sym, Ok(s) if s == soroban_sdk::Symbol::new(&env, "Initialized"))
            })
            .unwrap_or(false)
    });
    assert!(found, "Initialized event was not emitted");
    let _ = admin;
}

// ── TTL ───────────────────────────────────────────────────────────────────────

#[test]
fn test_dispute_readable_after_ttl_advance() {
    let (env, client, _, _, usdc_id, _) = setup();
    let amount = 500_0000000i128;
    let (sender, recipient, id) = open(&env, &client, &usdc_id, amount);

    // Advance well past the default entry TTL, then touch the contract again
    // so the instance/persistent TTLs are extended.
    env.ledger().set_sequence_number(env.ledger().sequence() + 1_000_000);
    let _ = client.get_dispute(&id);

    env.ledger().set_sequence_number(env.ledger().sequence() + 1_000_000);
    let d = client.get_dispute(&id);
    assert_eq!(d.sender, sender);
    assert_eq!(d.recipient, recipient);
    assert_eq!(d.amount, amount);
    assert_eq!(d.status, DisputeStatus::Open);
}

#[test]
fn test_dispute_record_survives_past_original_ttl_after_bumps() {
    let (env, client, _, _, usdc_id, _) = setup();
    let amount = 500_0000000i128;
    let (sender, recipient, id) = open(&env, &client, &usdc_id, amount);

    // The dispute record is written with an extended TTL on `open_dispute`.
    // Advance the ledger sequence in steps that each stay inside the
    // extended window, touching the record (read + write) so the TTL is
    // bumped again, and confirm the record is still readable at the end.
    let step = 500_000u32;
    for _ in 0..4 {
        env.ledger().set_sequence_number(env.ledger().sequence() + step);
        let d = client.get_dispute(&id);
        assert_eq!(d.sender, sender);
        assert_eq!(d.recipient, recipient);
        assert_eq!(d.amount, amount);
        assert_eq!(d.status, DisputeStatus::Open);
    }

    // Total sequence advance (2_000_000) is well past the original TTL, yet
    // the record is still live because each touch extended it.
    let d = client.get_dispute(&id);
    assert_eq!(d.sender, sender);
    assert_eq!(d.recipient, recipient);
    assert_eq!(d.amount, amount);
    assert_eq!(d.status, DisputeStatus::Open);
}

// ── open_dispute ──────────────────────────────────────────────────────────────

#[test]
fn test_open_dispute_returns_sequential_ids() {
    let (env, client, _, _, usdc_id, _) = setup();
    let amount = 500_0000000i128;
    let (_, _, id1) = open(&env, &client, &usdc_id, amount);
    let (_, _, id2) = open(&env, &client, &usdc_id, amount);
    assert_eq!(id1, 1);
    assert_eq!(id2, 2);
}

#[test]
fn test_open_dispute_stores_correct_fields() {
    let (env, client, _, _, usdc_id, _) = setup();
    let amount = 1_000_0000000i128;
    let (sender, recipient, id) = open(&env, &client, &usdc_id, amount);
    let d = client.get_dispute(&id);
    assert_eq!(d.sender, sender);
    assert_eq!(d.recipient, recipient);
    assert_eq!(d.amount, amount);
    assert_eq!(d.status, DisputeStatus::Open);
    assert_eq!(d.deadline, d.opened_at + 7 * 24 * 60 * 60);
}

#[test]
fn test_open_dispute_locks_usdc_in_contract() {
    let (env, client, _, _, usdc_id, _) = setup();
    let amount = 300_0000000i128;
    let (sender, _, _) = open(&env, &client, &usdc_id, amount);
    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&sender), 0);
}

#[test]
fn test_open_dispute_by_recipient() {
    let (env, client, _, _, usdc_id, _) = setup();
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    let amount = 200_0000000i128;
    mint(&env, &usdc_id, &recipient, amount + DEFAULT_FILING_FEE);
    let id = client.open_dispute(&recipient, &sender, &recipient, &amount);
    let d = client.get_dispute(&id);
    assert_eq!(d.status, DisputeStatus::Open);
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")]
fn test_open_dispute_zero_amount_panics() {
    let (env, client, _, _, _, _) = setup();
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    client.open_dispute(&sender, &sender, &recipient, &0);
}

#[test]
fn test_open_dispute_returns_filing_fee_to_opener_on_win() {
    let (env, client, _, arbitrator, usdc_id, _) = setup();
    let amount = 1_000_0000000i128;
    let (sender, _, id) = open(&env, &client, &usdc_id, amount);

    client.resolve_dispute(&arbitrator, &id, &false);
    env.ledger().with_mut(|li| li.timestamp += 24 * 60 * 60 + 1);
    client.finalize_resolution(&id);

    assert_eq!(
        TokenClient::new(&env, &usdc_id).balance(&sender),
        amount + DEFAULT_FILING_FEE
    );
}

#[test]
fn test_open_dispute_sends_filing_fee_to_fee_distributor_on_loss() {
    let (env, client, admin, arbitrator, usdc_id, _) = setup();
    let amount = 1_000_0000000i128;
    let (sender, recipient, id) = open(&env, &client, &usdc_id, amount);

    client.resolve_dispute(&arbitrator, &id, &true);
    env.ledger().with_mut(|li| li.timestamp += 24 * 60 * 60 + 1);
    client.finalize_resolution(&id);

    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&recipient), amount);
    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&admin), DEFAULT_FILING_FEE);
    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&sender), 0);
}

#[test]
#[should_panic(expected = "Error(Contract, #5)")]
fn test_open_dispute_insufficient_filing_fee_panics() {
    let (env, client, _, _, usdc_id, _) = setup();
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    mint(&env, &usdc_id, &sender, 10_000000);
    client.open_dispute(&sender, &sender, &recipient, &10_000000);
}

#[test]
fn test_fee_change_after_open_settles_original_fee() {
    let (env, client, admin, arbitrator, usdc_id, _) = setup();
    let amount = 1_000_0000000i128;
    let (sender, _, id) = open(&env, &client, &usdc_id, amount);

    // Raising the fee later must not change what this dispute refunds.
    client.update_filing_fee(&admin, &100_000000);
    client.resolve_dispute(&arbitrator, &id, &false);
    env.ledger().with_mut(|li| li.timestamp += 24 * 60 * 60 + 1);
    client.finalize_resolution(&id);

    assert_eq!(
        TokenClient::new(&env, &usdc_id).balance(&sender),
        amount + DEFAULT_FILING_FEE
    );
}

#[test]
fn test_update_filing_fee_applies_new_fee() {
    let (env, client, admin, _, usdc_id, _) = setup();
    let amount = 1_000_0000000i128;
    client.update_filing_fee(&admin, &100_000000);

    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    mint(&env, &usdc_id, &sender, amount + 100_000000);
    client.open_dispute(&sender, &sender, &recipient, &amount);

    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&sender), 0);
}

#[test]
#[should_panic(expected = "Error(Contract, #21)")]
fn test_update_filing_fee_non_admin_panics() {
    let (env, client, _, _, _, _) = setup();
    let impostor = Address::generate(&env);
    client.update_filing_fee(&impostor, &100_000000);
}

#[test]
#[should_panic(expected = "Error(Contract, #26)")]
fn test_update_filing_fee_above_cap_panics() {
    let (_, client, admin, _, _, _) = setup();
    client.update_filing_fee(&admin, &500_000_001);
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")]
fn test_open_dispute_third_party_panics() {
    let (env, client, _, _, usdc_id, _) = setup();
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    let third_party = Address::generate(&env);
    mint(&env, &usdc_id, &third_party, 100_0000000);
    client.open_dispute(&third_party, &sender, &recipient, &100_0000000);
}

// ── submit_evidence ───────────────────────────────────────────────────────────

fn ev_hash(env: &Env, seed: u8) -> BytesN<32> {
    BytesN::from_array(env, &[seed; 32])
}

#[test]
fn test_submit_evidence_by_sender() {
    let (env, client, _, _, usdc_id, _) = setup();
    let (sender, _, id) = open(&env, &client, &usdc_id, 500_0000000);
    let uri = Some(String::from_str(&env, "ipfs://QmSomeCIDHash1234567890"));
    let index = client.submit_evidence(&sender, &id, &ev_hash(&env, 1), &uri);
    assert_eq!(index, 0);
    let entries = client.get_evidence(&id, &0, &10);
    assert_eq!(entries.len(), 1);
    let e = entries.get(0).unwrap();
    assert_eq!(e.submitter, sender);
    assert_eq!(e.content_hash, ev_hash(&env, 1));
    assert_eq!(e.uri, uri);
}

#[test]
fn test_submit_evidence_by_recipient() {
    let (env, client, _, _, usdc_id, _) = setup();
    let (_, recipient, id) = open(&env, &client, &usdc_id, 500_0000000);
    client.submit_evidence(&recipient, &id, &ev_hash(&env, 2), &None);
    let e = client.get_evidence(&id, &0, &10).get(0).unwrap();
    assert_eq!(e.submitter, recipient);
    assert_eq!(e.uri, None);
}

#[test]
fn test_submit_evidence_appends_instead_of_overwriting() {
    let (env, client, _, _, usdc_id, _) = setup();
    let (sender, recipient, id) = open(&env, &client, &usdc_id, 500_0000000);
    client.submit_evidence(&sender, &id, &ev_hash(&env, 1), &None);
    client.submit_evidence(&recipient, &id, &ev_hash(&env, 2), &None);
    client.submit_evidence(&sender, &id, &ev_hash(&env, 3), &None);
    assert_eq!(client.get_evidence_count(&id), 3);
    let entries = client.get_evidence(&id, &0, &10);
    assert_eq!(entries.get(0).unwrap().content_hash, ev_hash(&env, 1));
    assert_eq!(entries.get(1).unwrap().content_hash, ev_hash(&env, 2));
    assert_eq!(entries.get(2).unwrap().content_hash, ev_hash(&env, 3));
    // Pagination.
    let page = client.get_evidence(&id, &1, &1);
    assert_eq!(page.len(), 1);
    assert_eq!(page.get(0).unwrap().content_hash, ev_hash(&env, 2));
}

#[test]
#[should_panic(expected = "Error(Contract, #8)")]
fn test_submit_evidence_per_party_cap() {
    let (env, client, _, _, usdc_id, _) = setup();
    let (sender, _, id) = open(&env, &client, &usdc_id, 500_0000000);
    for i in 0..6u8 {
        client.submit_evidence(&sender, &id, &ev_hash(&env, i), &None);
    }
}

#[test]
fn test_submit_evidence_cap_is_per_party() {
    let (env, client, _, _, usdc_id, _) = setup();
    let (sender, recipient, id) = open(&env, &client, &usdc_id, 500_0000000);
    for i in 0..5u8 {
        client.submit_evidence(&sender, &id, &ev_hash(&env, i), &None);
    }
    // The other party still has its own allowance.
    client.submit_evidence(&recipient, &id, &ev_hash(&env, 9), &None);
    assert_eq!(client.get_evidence_count(&id), 6);
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")]
fn test_submit_evidence_third_party_panics() {
    let (env, client, _, _, usdc_id, _) = setup();
    let (_, _, id) = open(&env, &client, &usdc_id, 500_0000000);
    let outsider = Address::generate(&env);
    client.submit_evidence(&outsider, &id, &ev_hash(&env, 1), &None);
}

#[test]
#[should_panic(expected = "Error(Contract, #7)")]
fn test_submit_evidence_uri_too_long_panics() {
    let (env, client, _, _, usdc_id, _) = setup();
    let (sender, _, id) = open(&env, &client, &usdc_id, 500_0000000);
    let long = [b'a'; 257];
    let uri = Some(String::from_bytes(&env, &long));
    client.submit_evidence(&sender, &id, &ev_hash(&env, 1), &uri);
}

#[test]
#[should_panic(expected = "Error(Contract, #10)")]
fn test_submit_evidence_after_deadline_panics() {
    let (env, client, _, _, usdc_id, _) = setup();
    let (sender, _, id) = open(&env, &client, &usdc_id, 500_0000000);
    env.ledger().with_mut(|li| li.timestamp += 7 * 24 * 60 * 60 + 1);
    client.submit_evidence(&sender, &id, &ev_hash(&env, 1), &None);
}

// ── resolve_dispute ───────────────────────────────────────────────────────────

#[test]
fn test_resolve_for_recipient_releases_funds() {
    let (env, client, _, arbitrator, usdc_id, _) = setup();
    let amount = 1_000_0000000i128;
    let (_, recipient, id) = open(&env, &client, &usdc_id, amount);

    client.resolve_dispute(&arbitrator, &id, &true);
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::Appealing);
    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&recipient), 0);

    env.ledger().with_mut(|li| li.timestamp += 24 * 60 * 60 + 1);
    client.finalize_resolution(&id);

    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&recipient), amount);
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::ResolvedForRecipient);
}

#[test]
fn test_resolve_for_sender_refunds_sender() {
    let (env, client, _, arbitrator, usdc_id, _) = setup();
    let amount = 800_0000000i128;
    let (sender, _, id) = open(&env, &client, &usdc_id, amount);

    client.resolve_dispute(&arbitrator, &id, &false);
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::Appealing);
    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&sender), 0);

    env.ledger().with_mut(|li| li.timestamp += 24 * 60 * 60 + 1);
    client.finalize_resolution(&id);

    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&sender), amount + DEFAULT_FILING_FEE); // winning opener gets the filing fee back
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::ResolvedForSender);
}

#[test]
#[should_panic(expected = "Error(Contract, #11)")]
fn test_resolve_non_arbitrator_panics() {
    let (env, client, _, _, usdc_id, _) = setup();
    let (_, _, id) = open(&env, &client, &usdc_id, 500_0000000);
    let impostor = Address::generate(&env);
    client.resolve_dispute(&impostor, &id, &true);
}

#[test]
#[should_panic(expected = "Error(Contract, #9)")]
fn test_resolve_already_resolved_panics() {
    let (env, client, _, arbitrator, usdc_id, _) = setup();
    let (_, _, id) = open(&env, &client, &usdc_id, 500_0000000);
    client.resolve_dispute(&arbitrator, &id, &true);
    client.resolve_dispute(&arbitrator, &id, &false);
}

#[test]
#[should_panic(expected = "dispute not found")]
fn test_resolve_nonexistent_dispute_panics() {
    let (_, client, _, arbitrator, _, _) = setup();
    client.resolve_dispute(&arbitrator, &999, &true);
}

// ── claim_expired ─────────────────────────────────────────────────────────────

#[test]
fn test_claim_expired_after_deadline_refunds_sender() {
    let (env, client, _, _, usdc_id, _) = setup();
    let amount = 600_0000000i128;
    let (sender, _, id) = open(&env, &client, &usdc_id, amount);
    env.ledger().with_mut(|li| li.timestamp += 7 * 24 * 60 * 60 + 1);
    client.claim_expired(&sender, &id);
    // Dispute amount and the filing fee both come back: the arbitrator missed
    // the deadline, so the opener is not penalised.
    assert_eq!(
        TokenClient::new(&env, &usdc_id).balance(&sender),
        amount + DEFAULT_FILING_FEE
    );
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::Expired);
}

#[test]
#[should_panic(expected = "Error(Contract, #25)")]
fn test_claim_expired_before_deadline_panics() {
    let (env, client, _, _, usdc_id, _) = setup();
    let (sender, _, id) = open(&env, &client, &usdc_id, 500_0000000);
    client.claim_expired(&sender, &id);
}

#[test]
#[should_panic(expected = "Error(Contract, #25)")]
fn test_claim_expired_exactly_at_deadline_panics() {
    let (env, client, _, _, usdc_id, _) = setup();
    let (sender, _, id) = open(&env, &client, &usdc_id, 500_0000000);
    env.ledger().with_mut(|li| li.timestamp += 7 * 24 * 60 * 60);
    client.claim_expired(&sender, &id);
}

#[test]
#[should_panic(expected = "Error(Contract, #24)")]
fn test_claim_expired_wrong_caller_panics() {
    let (env, client, _, _, usdc_id, _) = setup();
    let (_, _, id) = open(&env, &client, &usdc_id, 500_0000000);
    env.ledger().with_mut(|li| li.timestamp += 7 * 24 * 60 * 60 + 1);
    let impostor = Address::generate(&env);
    client.claim_expired(&impostor, &id);
}

#[test]
#[should_panic(expected = "Error(Contract, #9)")]
fn test_claim_expired_after_resolution_panics() {
    let (env, client, _, arbitrator, usdc_id, _) = setup();
    let (sender, _, id) = open(&env, &client, &usdc_id, 500_0000000);
    client.resolve_dispute(&arbitrator, &id, &false);
    env.ledger().with_mut(|li| li.timestamp += 7 * 24 * 60 * 60 + 1);
    client.claim_expired(&sender, &id);
}

// ── get_dispute ───────────────────────────────────────────────────────────────

#[test]
#[should_panic(expected = "dispute not found")]
fn test_get_dispute_nonexistent_panics() {
    let (_, client, _, _, _, _) = setup();
    client.get_dispute(&0);
}

// ── arbitrator handoff (propose + accept) ─────────────────────────────────────

#[test]
fn test_propose_and_accept_arbitrator_updates_arbitrator() {
    let (env, client, admin, _, usdc_id, _) = setup();
    let new_arb = Address::generate(&env);
    client.propose_new_arbitrator(&admin, &new_arb);
    client.accept_arbitrator(&new_arb);
    let amount = 200_0000000i128;
    let (_, recipient, id) = open(&env, &client, &usdc_id, amount);
    client.resolve_dispute(&new_arb, &id, &true);
    env.ledger().with_mut(|li| li.timestamp += 24 * 60 * 60 + 1);
    client.finalize_resolution(&id);
    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&recipient), amount);
}

#[test]
#[should_panic(expected = "Error(Contract, #21)")]
fn test_propose_new_arbitrator_non_admin_panics() {
    let (env, client, _, _, _, _) = setup();
    let impostor = Address::generate(&env);
    let new_arb = Address::generate(&env);
    client.propose_new_arbitrator(&impostor, &new_arb);
}

// ── appeal ────────────────────────────────────────────────────────────────────

#[test]
fn test_appeal_by_sender_sets_under_appeal() {
    let (env, client, _, arbitrator, usdc_id, _) = setup();
    let amount = 500_0000000i128;
    let (sender, _, id) = open(&env, &client, &usdc_id, amount);
    client.resolve_dispute(&arbitrator, &id, &true);
    client.appeal(&sender, &id);
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::UnderAppeal);
}

#[test]
fn test_appeal_by_recipient_sets_under_appeal() {
    let (env, client, _, arbitrator, usdc_id, _) = setup();
    let amount = 500_0000000i128;
    let (_, recipient, id) = open(&env, &client, &usdc_id, amount);
    client.resolve_dispute(&arbitrator, &id, &false);
    client.appeal(&recipient, &id);
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::UnderAppeal);
}

#[test]
#[should_panic(expected = "Error(Contract, #14)")]
fn test_second_appeal_panics() {
    let (env, client, _, arbitrator, usdc_id, _) = setup();
    let amount = 500_0000000i128;
    let (sender, _, id) = open(&env, &client, &usdc_id, amount);
    client.resolve_dispute(&arbitrator, &id, &true);
    client.appeal(&sender, &id);
    client.appeal(&sender, &id);
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")]
fn test_appeal_by_third_party_panics() {
    let (env, client, _, arbitrator, usdc_id, _) = setup();
    let amount = 500_0000000i128;
    let (_, _, id) = open(&env, &client, &usdc_id, amount);
    client.resolve_dispute(&arbitrator, &id, &true);
    let outsider = Address::generate(&env);
    client.appeal(&outsider, &id);
}

#[test]
#[should_panic(expected = "Error(Contract, #16)")]
fn test_appeal_after_deadline_panics() {
    let (env, client, _, arbitrator, usdc_id, _) = setup();
    let amount = 500_0000000i128;
    let (sender, _, id) = open(&env, &client, &usdc_id, amount);
    client.resolve_dispute(&arbitrator, &id, &true);
    env.ledger().with_mut(|li| li.timestamp += 24 * 60 * 60 + 1);
    client.appeal(&sender, &id);
}

#[test]
#[should_panic(expected = "Error(Contract, #15)")]
fn test_appeal_on_open_dispute_panics() {
    let (env, client, _, _, usdc_id, _) = setup();
    let amount = 500_0000000i128;
    let (sender, _, id) = open(&env, &client, &usdc_id, amount);
    client.appeal(&sender, &id);
}

// ── finalize_resolution ───────────────────────────────────────────────────────

#[test]
fn test_no_appeal_finalized_after_deadline() {
    let (env, client, _, arbitrator, usdc_id, _) = setup();
    let amount = 700_0000000i128;
    let (_, recipient, id) = open(&env, &client, &usdc_id, amount);
    client.resolve_dispute(&arbitrator, &id, &true);
    env.ledger().with_mut(|li| li.timestamp += 24 * 60 * 60 + 1);
    client.finalize_resolution(&id);
    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&recipient), amount);
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::ResolvedForRecipient);
}

#[test]
#[should_panic(expected = "Error(Contract, #22)")]
fn test_appeal_filed_blocks_finalization() {
    let (env, client, _, arbitrator, usdc_id, _) = setup();
    let amount = 700_0000000i128;
    let (sender, _, id) = open(&env, &client, &usdc_id, amount);
    client.resolve_dispute(&arbitrator, &id, &true);
    client.appeal(&sender, &id);
    env.ledger().with_mut(|li| li.timestamp += 24 * 60 * 60 + 1);
    client.finalize_resolution(&id);
}

#[test]
#[should_panic(expected = "Error(Contract, #17)")]
fn test_finalize_before_deadline_panics() {
    let (env, client, _, arbitrator, usdc_id, _) = setup();
    let amount = 500_0000000i128;
    let (_, _, id) = open(&env, &client, &usdc_id, amount);
    client.resolve_dispute(&arbitrator, &id, &true);
    client.finalize_resolution(&id);
}

#[test]
#[should_panic(expected = "Error(Contract, #22)")]
fn test_finalize_open_dispute_panics() {
    let (env, client, _, _, usdc_id, _) = setup();
    let amount = 500_0000000i128;
    let (_, _, id) = open(&env, &client, &usdc_id, amount);
    client.finalize_resolution(&id);
}

// ── resolve_appeal ────────────────────────────────────────────────────────────

#[test]
fn test_super_arbitrator_resolution_for_recipient() {
    let (env, client, _, arbitrator, usdc_id, super_arbitrator) = setup();
    let amount = 900_0000000i128;
    let (sender, recipient, id) = open(&env, &client, &usdc_id, amount);
    client.resolve_dispute(&arbitrator, &id, &false);
    client.appeal(&sender, &id);
    client.resolve_appeal(&super_arbitrator, &id, &true);
    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&recipient), amount);
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::ResolvedForRecipient);
}

#[test]
fn test_super_arbitrator_resolution_for_sender() {
    let (env, client, _, arbitrator, usdc_id, super_arbitrator) = setup();
    let amount = 900_0000000i128;
    let (sender, recipient, id) = open(&env, &client, &usdc_id, amount);
    client.resolve_dispute(&arbitrator, &id, &true);
    client.appeal(&recipient, &id);
    client.resolve_appeal(&super_arbitrator, &id, &false);
    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&sender), amount + DEFAULT_FILING_FEE); // winning opener gets the filing fee back
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::ResolvedForSender);
}

#[test]
#[should_panic(expected = "Error(Contract, #12)")]
fn test_resolve_appeal_non_super_arbitrator_panics() {
    let (env, client, _, arbitrator, usdc_id, _) = setup();
    let amount = 500_0000000i128;
    let (sender, _, id) = open(&env, &client, &usdc_id, amount);
    client.resolve_dispute(&arbitrator, &id, &true);
    client.appeal(&sender, &id);
    let impostor = Address::generate(&env);
    client.resolve_appeal(&impostor, &id, &false);
}

#[test]
#[should_panic(expected = "Error(Contract, #18)")]
fn test_resolve_appeal_without_appeal_panics() {
    let (env, client, _, arbitrator, usdc_id, super_arbitrator) = setup();
    let amount = 500_0000000i128;
    let (_, _, id) = open(&env, &client, &usdc_id, amount);
    client.resolve_dispute(&arbitrator, &id, &true);
    client.resolve_appeal(&super_arbitrator, &id, &false);
}

// ── set_super_arbitrator ──────────────────────────────────────────────────────

#[test]
fn test_set_super_arbitrator_updates_address() {
    let (env, client, admin, arbitrator, usdc_id, _) = setup();
    let new_super = Address::generate(&env);
    client.set_super_arbitrator(&admin, &new_super);
    let amount = 300_0000000i128;
    let (sender, recipient, id) = open(&env, &client, &usdc_id, amount);
    client.resolve_dispute(&arbitrator, &id, &false);
    client.appeal(&sender, &id);
    client.resolve_appeal(&new_super, &id, &true);
    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&recipient), amount);
}

#[test]
#[should_panic(expected = "Error(Contract, #21)")]
fn test_set_super_arbitrator_non_admin_panics() {
    let (env, client, _, _, _, _) = setup();
    let impostor = Address::generate(&env);
    let new_super = Address::generate(&env);
    client.set_super_arbitrator(&impostor, &new_super);
}

// ── admin rotation (propose + accept + cancel) ────────────────────────────────

const ADMIN_ROTATION_DELAY: u64 = 24 * 60 * 60;

#[test]
fn test_propose_and_accept_admin_rotates_admin() {
    let (env, client, admin, _, _, _) = setup();
    let new_admin = Address::generate(&env);
    client.propose_admin(&admin, &new_admin);
    env.ledger().with_mut(|li| li.timestamp += ADMIN_ROTATION_DELAY + 1);
    client.accept_admin(&new_admin);

    // New admin can perform admin-only actions.
    let new_super = Address::generate(&env);
    client.set_super_arbitrator(&new_admin, &new_super);
}

#[test]
#[should_panic(expected = "admin rotation delay has not elapsed")]
fn test_accept_admin_before_delay_panics() {
    let (env, client, admin, _, _, _) = setup();
    let new_admin = Address::generate(&env);
    client.propose_admin(&admin, &new_admin);
    env.ledger().with_mut(|li| li.timestamp += ADMIN_ROTATION_DELAY - 1);
    client.accept_admin(&new_admin);
}

#[test]
#[should_panic]
fn test_accept_admin_requires_new_admin_auth() {
    let (env, client, admin, _, _, _) = setup();
    let new_admin = Address::generate(&env);
    client.propose_admin(&admin, &new_admin);
    env.ledger().with_mut(|li| li.timestamp += ADMIN_ROTATION_DELAY + 1);
    // Drop the blanket auth mock: the new admin's signature is required.
    env.set_auths(&[]);
    client.accept_admin(&new_admin);
}

#[test]
#[should_panic(expected = "Error(Contract, #21)")]
fn test_propose_admin_non_admin_panics() {
    let (env, client, _, _, _, _) = setup();
    let impostor = Address::generate(&env);
    let new_admin = Address::generate(&env);
    client.propose_admin(&impostor, &new_admin);
}

#[test]
#[should_panic(expected = "Error(Contract, #21)")]
fn test_old_admin_loses_privileges_after_rotation() {
    let (env, client, admin, _, _, _) = setup();
    let new_admin = Address::generate(&env);
    client.propose_admin(&admin, &new_admin);
    env.ledger().with_mut(|li| li.timestamp += ADMIN_ROTATION_DELAY + 1);
    client.accept_admin(&new_admin);

    // The old admin must no longer be able to perform admin-only actions.
    client.set_super_arbitrator(&admin, &Address::generate(&env));
}

#[test]
fn test_cancel_admin_proposal_blocks_accept() {
    let (env, client, admin, _, _, _) = setup();
    let new_admin = Address::generate(&env);
    client.propose_admin(&admin, &new_admin);
    client.cancel_admin_proposal(&admin);
    env.ledger().with_mut(|li| li.timestamp += ADMIN_ROTATION_DELAY + 1);
    // After cancellation there is no pending proposal to accept.
    let result = client.try_accept_admin(&new_admin);
    assert!(result.is_err());
}

#[test]
#[should_panic(expected = "Error(Contract, #21)")]
fn test_cancel_admin_proposal_non_admin_panics() {
    let (env, client, admin, _, _, _) = setup();
    let new_admin = Address::generate(&env);
    let impostor = Address::generate(&env);
    client.propose_admin(&admin, &new_admin);
    client.cancel_admin_proposal(&impostor);
}

// ── cast_vote / multi-arbitrator panel ───────────────────────────────────────
//
// Panel setup: 3 arbitrators, quorum = 6001 bps (>60%).
// Quorum math: votes_for_side * 10_000 > quorum_bps * panel_size
//   2 of 3 votes → 20_000 > 18_003  ✓ quorum reached
//   1 of 3 votes → 10_000 < 18_003  ✗ no quorum

/// Helper: build a client, add 3 panel arbitrators, open a dispute.
/// Returns (env, client, usdc_id, arb1, arb2, arb3, sender, recipient, dispute_id).
fn setup_panel() -> (
    Env,
    DisputeResolutionContractClient<'static>,
    Address, // usdc_id
    Address, // arb1
    Address, // arb2
    Address, // arb3
    Address, // sender
    Address, // recipient
    u64,     // dispute_id
) {
    let (env, client, admin, _, usdc_id, _) = setup();

    let arb1 = Address::generate(&env);
    let arb2 = Address::generate(&env);
    let arb3 = Address::generate(&env);

    client.add_arbitrator(&admin, &arb1);
    client.add_arbitrator(&admin, &arb2);
    client.add_arbitrator(&admin, &arb3);

    // Default quorum is already 6001 bps — matches our requirement.

    let amount = 1_000_0000000i128;
    let (sender, recipient, id) = open(&env, &client, &usdc_id, amount);

    (env, client, usdc_id, arb1, arb2, arb3, sender, recipient, id)
}

/// Acceptance criterion: quorum for recipient — 2-of-3 vote for_recipient=true
/// → funds immediately released to recipient, status = ResolvedForRecipient.
#[test]
fn test_cast_vote_quorum_for_recipient() {
    let (env, client, usdc_id, arb1, arb2, _arb3, _sender, recipient, id) = setup_panel();
    let amount = 1_000_0000000i128;

    // First vote: no quorum yet.
    client.cast_vote(&arb1, &id, &true);
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::Open);
    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&recipient), 0);

    // Second vote: 2-of-3 → quorum reached, funds released.
    client.cast_vote(&arb2, &id, &true);
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::ResolvedForRecipient);
    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&recipient), amount);
}

/// Acceptance criterion: quorum for sender — 2-of-3 vote for_recipient=false
/// → funds refunded to sender, status = ResolvedForSender.
#[test]
fn test_cast_vote_quorum_for_sender() {
    let (env, client, usdc_id, arb1, arb2, _arb3, sender, _recipient, id) = setup_panel();
    let amount = 1_000_0000000i128;

    // First vote: no quorum yet.
    client.cast_vote(&arb1, &id, &false);
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::Open);
    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&sender), 0);

    // Second vote: 2-of-3 → quorum reached, funds refunded.
    client.cast_vote(&arb2, &id, &false);
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::ResolvedForSender);
    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&sender), amount + DEFAULT_FILING_FEE); // winning opener gets the filing fee back
}

/// Acceptance criterion: no quorum — only 1-of-3 votes cast, split 1-for-recipient
/// and 1-for-sender → neither side exceeds quorum, funds remain locked.
#[test]
fn test_cast_vote_no_quorum_funds_stay_locked() {
    let (env, client, usdc_id, arb1, arb2, _arb3, _sender, _recipient, id) = setup_panel();

    // Split votes: 1 for recipient, 1 for sender → neither reaches 2-of-3.
    client.cast_vote(&arb1, &id, &true);
    client.cast_vote(&arb2, &id, &false);

    // Dispute still open, funds remain locked in contract (both balances = 0).
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::Open);
    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&_recipient), 0);
    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&_sender), 0);
}

/// Acceptance criterion: duplicate vote rejected — an arbitrator cannot vote twice.
#[test]
#[should_panic(expected = "Error(Contract, #31)")]
fn test_cast_vote_duplicate_rejected() {
    let (_, client, _, arb1, _arb2, _arb3, _, _, id) = setup_panel();

    client.cast_vote(&arb1, &id, &true);
    // Second call from the same arbitrator must panic.
    client.cast_vote(&arb1, &id, &false);
}

// ── escrow cross-contract hook ────────────────────────────────────────────────

#[test]
fn test_set_and_get_escrow_contract() {
    let (env, client, admin, _, _, _) = setup();
    let escrow = Address::generate(&env);
    assert!(client.get_escrow_contract().is_none());
    client.set_escrow_contract(&admin, &escrow);
    assert_eq!(client.get_escrow_contract().unwrap(), escrow);
}

#[test]
#[should_panic(expected = "Error(Contract, #21)")]
fn test_set_escrow_contract_non_admin_panics() {
    let (env, client, _, _, _, _) = setup();
    let impostor = Address::generate(&env);
    let escrow = Address::generate(&env);
    client.set_escrow_contract(&impostor, &escrow);
}

#[test]
#[should_panic]
fn test_open_escrow_dispute_non_escrow_caller_panics() {
    let (env, client, admin, _, _, _) = setup();
    let escrow = Address::generate(&env);
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    let agent = Address::generate(&env);
    client.set_escrow_contract(&admin, &escrow);
    // Drop the blanket auth mock: a top-level caller cannot produce the
    // escrow contract's authorization, so this must be rejected.
    env.set_auths(&[]);
    client.open_escrow_dispute(&escrow, &sender, &sender, &recipient, &500_0000000);
    // Without the escrow contract's authorization (i.e. it is not the direct
    // invoker), the call must be rejected.
    env.set_auths(&[]);
    client.open_escrow_dispute(&escrow, &1u64, &sender, &recipient, &agent, &500_0000000, &false);
}

#[test]
#[should_panic(expected = "Error(Contract, #20)")]
fn test_open_escrow_dispute_unregistered_escrow_panics() {
    let (env, client, admin, _, _, _) = setup();
    let registered = Address::generate(&env);
    let other = Address::generate(&env);
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    client.set_escrow_contract(&admin, &registered);
    client.open_escrow_dispute(&other, &sender, &sender, &recipient, &500_0000000);
}

#[test]
fn test_open_escrow_dispute_charges_filing_fee() {
    let (env, client, admin, _, usdc_id, _) = setup();
    let escrow = Address::generate(&env);
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    client.set_escrow_contract(&admin, &escrow);
    mint(&env, &usdc_id, &recipient, DEFAULT_FILING_FEE);

    let id = client.open_escrow_dispute(&escrow, &recipient, &sender, &recipient, &500_0000000);

    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&recipient), 0);
    assert_eq!(
        TokenClient::new(&env, &usdc_id).balance(&client.address),
        DEFAULT_FILING_FEE
    );
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::Open);
}

#[test]
#[should_panic(expected = "Error(Contract, #5)")]
fn test_open_escrow_dispute_without_fee_balance_panics() {
    let (env, client, admin, _, _, _) = setup();
    let escrow = Address::generate(&env);
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    client.set_escrow_contract(&admin, &escrow);
    client.open_escrow_dispute(&escrow, &sender, &sender, &recipient, &500_0000000);
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")]
fn test_open_escrow_dispute_third_party_opener_panics() {
    let (env, client, admin, _, usdc_id, _) = setup();
    let escrow = Address::generate(&env);
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    let outsider = Address::generate(&env);
    client.set_escrow_contract(&admin, &escrow);
    mint(&env, &usdc_id, &outsider, DEFAULT_FILING_FEE);
    client.open_escrow_dispute(&escrow, &outsider, &sender, &recipient, &500_0000000);
    let escrow = Address::generate(&env);
    let impostor = Address::generate(&env);
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    let agent = Address::generate(&env);
    client.set_escrow_contract(&admin, &escrow);
    client.open_escrow_dispute(&impostor, &1u64, &sender, &recipient, &agent, &500_0000000, &false);
    // Drop the blanket auth mock: a caller that is not the escrow contract
    // cannot produce `escrow.require_auth()`, so this must be rejected.
    env.set_auths(&[]);
    client.open_escrow_dispute(&escrow, &sender, &recipient, &500_0000000);
}

#[test]
#[should_panic(expected = "Error(Contract, #20)")]
fn test_open_escrow_dispute_unregistered_escrow_panics() {
    let (env, client, admin, _, _, _) = setup();
    let escrow = Address::generate(&env);
    let impostor = Address::generate(&env);
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    client.set_escrow_contract(&admin, &escrow);
    client.open_escrow_dispute(&impostor, &sender, &recipient, &500_0000000);
}

#[test]
#[should_panic]
fn test_open_escrow_dispute_non_escrow_caller_panics() {
    let (env, client, admin, _, _, _) = setup();
    let escrow = Address::generate(&env);
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    client.set_escrow_contract(&admin, &escrow);
    // Drop the blanket auth mock: a top-level caller cannot produce the
    // escrow contract's authorization, so this must be rejected.
    env.set_auths(&[]);
    client.open_escrow_dispute(&escrow, &sender, &recipient, &500_0000000);
}

// ── SC-207: conflict of interest ─────────────────────────────────────────────

/// Panel of 3 where `arb1` is also the dispute's sender. Returns
/// (env, client, admin, usdc_id, arb1, arb2, arb3, recipient, dispute_id).
fn setup_conflicted_panel() -> (
    Env,
    DisputeResolutionContractClient<'static>,
    Address,
    Address,
    Address,
    Address,
    Address,
    Address,
    u64,
) {
    let (env, client, admin, _, usdc_id, _) = setup();
    let arb1 = Address::generate(&env);
    let arb2 = Address::generate(&env);
    let arb3 = Address::generate(&env);
    client.add_arbitrator(&admin, &arb1);
    client.add_arbitrator(&admin, &arb2);
    client.add_arbitrator(&admin, &arb3);

    let amount = 1_000_0000000i128;
    let recipient = Address::generate(&env);
    mint(&env, &usdc_id, &arb1, amount + DEFAULT_FILING_FEE);
    let id = client.open_dispute(&arb1, &arb1, &recipient, &amount);
    (env, client, admin, usdc_id, arb1, arb2, arb3, recipient, id)
}

#[test]
#[should_panic(expected = "Error(Contract, #13)")]
fn test_cast_vote_by_sender_arbitrator_panics() {
    let (_, client, _, _, arb1, _, _, _, id) = setup_conflicted_panel();
    client.cast_vote(&arb1, &id, &false);
}

#[test]
#[should_panic(expected = "Error(Contract, #13)")]
fn test_cast_vote_by_recipient_arbitrator_panics() {
    let (env, client, admin, _, usdc_id, _) = setup();
    let arb = Address::generate(&env);
    client.add_arbitrator(&admin, &arb);
    let sender = Address::generate(&env);
    let amount = 500_0000000i128;
    mint(&env, &usdc_id, &sender, amount + DEFAULT_FILING_FEE);
    let id = client.open_dispute(&sender, &sender, &arb, &amount);
    client.cast_vote(&arb, &id, &true);
}

#[test]
#[should_panic(expected = "Error(Contract, #13)")]
fn test_cast_vote_by_agent_arbitrator_panics() {
    let (env, client, admin, _, usdc_id, _) = setup();
    let agent = Address::generate(&env);
    client.add_arbitrator(&admin, &agent);
    let escrow = Address::generate(&env);
    client.set_escrow_contract(&admin, &escrow);
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    mint(&env, &usdc_id, &sender, DEFAULT_FILING_FEE);
    let id = client.open_escrow_dispute(
        &escrow, &sender, &1u64, &sender, &recipient, &agent, &500_0000000, &false,
    );
    client.cast_vote(&agent, &id, &false);
}

#[test]
fn test_quorum_denominator_excludes_conflicted_arbitrator() {
    // arb1 is recused, so the eligible panel is {arb2, arb3}. Under the
    // default >60 % quorum both eligible members must agree.
    let (env, client, _, usdc_id, _arb1, arb2, arb3, recipient, id) = setup_conflicted_panel();
    let amount = 1_000_0000000i128;

    client.cast_vote(&arb2, &id, &true);
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::Open);

    client.cast_vote(&arb3, &id, &true);
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::ResolvedForRecipient);
    assert_eq!(TokenClient::new(&env, &usdc_id).balance(&recipient), amount);
}

#[test]
fn test_quorum_reached_with_lower_bps_over_eligible_panel() {
    // With a 40 % quorum, 1-of-2 eligible members (5_000 bps) passes while
    // 1-of-3 (3_333 bps) would not — proving the recused member is excluded
    // from the quorum denominator.
    let (env, client, admin, usdc_id, _arb1, arb2, _arb3, recipient, id) =
        setup_conflicted_panel();
    client.set_quorum_bps(&admin, &4_000u32);

    client.cast_vote(&arb2, &id, &true);
    assert_eq!(client.get_dispute(&id).status, DisputeStatus::ResolvedForRecipient);
    assert_eq!(
        TokenClient::new(&env, &usdc_id).balance(&recipient),
        1_000_0000000i128
    );
}

#[test]
fn test_open_dispute_emits_arbitrator_recused() {
    let (env, _client, _, _, _, _, _, _, _) = setup_conflicted_panel();
    let found = env.events().all().iter().any(|(_, topics, _)| {
        topics
            .get(0)
            .map(|t| {
                let sym: Result<soroban_sdk::Symbol, _> = t.try_into_val(&env);
                matches!(sym, Ok(s) if s == soroban_sdk::Symbol::new(&env, "ArbitratorRecused"))
            })
            .unwrap_or(false)
    });
    assert!(found, "ArbitratorRecused event was not emitted");
}

#[test]
#[should_panic(expected = "Error(Contract, #13)")]
fn test_resolve_dispute_by_party_arbitrator_panics() {
    let (env, client, _, arbitrator, usdc_id, _) = setup();
    let recipient = Address::generate(&env);
    let amount = 500_0000000i128;
    mint(&env, &usdc_id, &arbitrator, amount + DEFAULT_FILING_FEE);
    // The arbitrator opens a dispute against a counterparty, then tries to
    // resolve it in their own favour.
    let id = client.open_dispute(&arbitrator, &arbitrator, &recipient, &amount);
    client.resolve_dispute(&arbitrator, &id, &false);
}

#[test]
#[should_panic(expected = "Error(Contract, #13)")]
fn test_resolve_dispute_for_agent_by_agent_arbitrator_panics() {
    let (env, client, admin, arbitrator, usdc_id, _) = setup();
    let escrow = Address::generate(&env);
    client.set_escrow_contract(&admin, &escrow);
    let sender = Address::generate(&env);
    let recipient = Address::generate(&env);
    mint(&env, &usdc_id, &sender, DEFAULT_FILING_FEE);
    let id = client.open_escrow_dispute(
        &escrow, &sender, &1u64, &sender, &recipient, &arbitrator, &500_0000000, &false,
    );
    client.resolve_dispute_for_agent(&arbitrator, &id);
}

#[test]
#[should_panic(expected = "Error(Contract, #13)")]
fn test_resolve_appeal_by_party_super_arbitrator_panics() {
    let (env, client, _, arbitrator, usdc_id, super_arbitrator) = setup();
    let sender = Address::generate(&env);
    let amount = 500_0000000i128;
    mint(&env, &usdc_id, &sender, amount + DEFAULT_FILING_FEE);
    let id = client.open_dispute(&sender, &sender, &super_arbitrator, &amount);
    client.resolve_dispute(&arbitrator, &id, &false);
    client.appeal(&super_arbitrator, &id);
    client.resolve_appeal(&super_arbitrator, &id, &true);
}

#[test]
fn test_substitute_super_arbitrator_resolves_conflicted_appeal() {
    let (env, client, admin, arbitrator, usdc_id, super_arbitrator) = setup();
    let sender = Address::generate(&env);
    let amount = 500_0000000i128;
    mint(&env, &usdc_id, &sender, amount + DEFAULT_FILING_FEE);
    let id = client.open_dispute(&sender, &sender, &super_arbitrator, &amount);
    client.resolve_dispute(&arbitrator, &id, &false);
    client.appeal(&super_arbitrator, &id);

    let substitute = Address::generate(&env);
    client.assign_substitute_super_arbitrator(&admin, &id, &substitute);
    client.resolve_appeal(&substitute, &id, &false);

    assert_eq!(client.get_dispute(&id).status, DisputeStatus::ResolvedForSender);
    assert_eq!(
        TokenClient::new(&env, &usdc_id).balance(&sender),
        amount + DEFAULT_FILING_FEE
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #29)")]
fn test_substitute_super_arbitrator_requires_conflict() {
    let (env, client, admin, _, usdc_id, _) = setup();
    let (_, _, id) = open(&env, &client, &usdc_id, 500_0000000i128);
    client.assign_substitute_super_arbitrator(&admin, &id, &Address::generate(&env));
}
