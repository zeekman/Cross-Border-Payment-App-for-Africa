use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger as _},
    token, Address, Bytes, Env,
};

use agent_escrow_contract::{AgentEscrowContract, AgentEscrowContractClient};
use dispute_resolution_contract::{DisputeResolutionContract, DisputeResolutionContractClient};
use escrow_contract::{EscrowContract, EscrowContractClient};
use fee_distributor_contract::{FeeDistributorContract, FeeDistributorContractClient};
use kyc_attestation_contract::{KycAttestationContract, KycAttestationContractClient};
use loyalty_token_contract::{LoyaltyTokenContract, LoyaltyTokenContractClient};
use multisig_approval_contract::{MultisigApprovalContract, MultisigApprovalContractClient};
use recurring_payments_contract::{RecurringPaymentsContract, RecurringPaymentsContractClient};
use savings_vault_contract::{SavingsVaultContract, SavingsVaultContractClient};

struct System<'a> {
    env: Env,
    admin: Address,
    usdc: token::Client<'a>,
    usdc_admin: token::StellarAssetClient<'a>,
    kyc: KycAttestationContractClient<'a>,
    escrow: EscrowContractClient<'a>,
    dispute: DisputeResolutionContractClient<'a>,
    fees: FeeDistributorContractClient<'a>,
    arbitrator: Address,
}

/// Deploy every contract into one `Env` and wire them to a shared USDC token.
fn setup<'a>() -> System<'a> {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let arbitrator = Address::generate(&env);
    let usdc_id = env.register_stellar_asset_contract(admin.clone());

    let kyc = KycAttestationContractClient::new(&env, &env.register_contract(None, KycAttestationContract));
    let escrow = EscrowContractClient::new(&env, &env.register_contract(None, EscrowContract));
    let dispute = DisputeResolutionContractClient::new(&env, &env.register_contract(None, DisputeResolutionContract));
    let fees = FeeDistributorContractClient::new(&env, &env.register_contract(None, FeeDistributorContract));

    kyc.initialize(&admin);
    escrow.initialize(&admin, &usdc_id);
    dispute.initialize(&admin, &arbitrator, &usdc_id);
    fees.initialize(&admin, &usdc_id);

    System {
        usdc: token::Client::new(&env, &usdc_id),
        usdc_admin: token::StellarAssetClient::new(&env, &usdc_id),
        env,
        admin,
        kyc,
        escrow,
        dispute,
        fees,
        arbitrator,
    }
}

#[test]
fn kyc_escrow_release_fee_dispute_flow() {
    let s = setup();
    let (sender, recipient, agent) = (
        Address::generate(&s.env),
        Address::generate(&s.env),
        Address::generate(&s.env),
    );
    s.usdc_admin.mint(&sender, &20_000);

    // KYC gate
    assert!(!s.kyc.is_verified(&sender));
    s.kyc.attest(&s.admin, &sender, &Bytes::from_slice(&s.env, b"kyc-hash"));
    assert!(s.kyc.is_verified(&sender));

    // Escrow create → confirm delivery → release with a 2% fee
    let id = s.escrow.create_escrow(&sender, &recipient, &agent, &10_000, &200);
    assert_eq!(s.usdc.balance(&s.escrow.address), 10_000);
    s.escrow.confirm_delivery(&agent, &id);
    s.escrow.release_escrow(&agent, &id);
    assert_eq!(s.usdc.balance(&agent), 9_800);
    assert_eq!(s.escrow.get_accumulated_fees(), 200);
    assert!(!s.env.events().all().is_empty());

    // Fees move from escrow to the fee distributor
    s.escrow.withdraw_fees(&s.admin, &200);
    s.fees.deposit_fee(&s.admin, &200);
    assert_eq!(s.fees.get_accumulated_fees(), 200);
    assert_eq!(s.usdc.balance(&s.fees.address), 200);

    // Dispute → resolution in the recipient's favour
    let did = s.dispute.open_dispute(&sender, &sender, &recipient, &5_000);
    assert_eq!(s.usdc.balance(&s.dispute.address), 5_000);
    s.dispute.resolve_dispute(&s.arbitrator, &did, &true);
    assert_eq!(s.usdc.balance(&recipient), 5_000);
    assert_eq!(s.usdc.balance(&sender), 5_000);
}

#[test]
fn recurring_payment_with_fee_flow() {
    let s = setup();
    let recurring = RecurringPaymentsContractClient::new(
        &s.env,
        &s.env.register_contract(None, RecurringPaymentsContract),
    );
    recurring.initialize(&s.usdc.address);

    let (sender, recipient) = (Address::generate(&s.env), Address::generate(&s.env));
    s.usdc_admin.mint(&sender, &10_000);
    s.usdc.approve(&sender, &recurring.address, &10_000, &(s.env.ledger().sequence() + 1_000));

    let interval = 86_400u64;
    let sid = recurring.authorize_recurring(&sender, &recipient, &1_000, &interval);
    s.env.ledger().with_mut(|l| l.timestamp += interval);
    recurring.execute_payment(&s.admin, &sid);
    assert_eq!(s.usdc.balance(&recipient), 1_000);

    // Recipient pays the platform fee into the distributor
    s.fees.deposit_fee(&recipient, &10);
    assert_eq!(s.fees.get_accumulated_fees(), 10);
    assert_eq!(s.usdc.balance(&sender), 9_000);
}

#[test]
fn recurring_payment_fee_routes_through_fee_distributor() {
    let s = setup();
    let recurring = RecurringPaymentsContractClient::new(
        &s.env,
        &s.env.register_contract(None, RecurringPaymentsContract),
    );
    recurring.initialize(&s.usdc.address);
    // Route recurring-payment fees through the fee distributor instead of the admin EOA.
    recurring.set_fee_distributor(&s.admin, &s.fees.address);

    let (sender, recipient) = (Address::generate(&s.env), Address::generate(&s.env));
    s.usdc_admin.mint(&sender, &10_000);
    s.usdc.approve(&sender, &recurring.address, &10_000, &(s.env.ledger().sequence() + 1_000));

    let interval = 86_400u64;
    let fee_bps = 100u32; // 1%
    let sid = recurring.authorize_recurring(&sender, &recipient, &1_000, &interval, &fee_bps);
    s.env.ledger().with_mut(|l| l.timestamp += interval);
    recurring.execute_payment(&s.admin, &sid);

    // Recipient receives the full amount; the fee is pulled into the distributor.
    assert_eq!(s.usdc.balance(&recipient), 1_000);
    assert_eq!(s.usdc.balance(&sender), 8_990);
    assert_eq!(s.usdc.balance(&s.fees.address), 10);

    // The fee is recorded in the distributor's ledger and split into the agent pool.
    assert_eq!(s.fees.get_accumulated_fees(&s.usdc.address), 10);
    assert!(s.fees.get_agent_pool(&s.usdc.address) > 0);
}

#[test]
fn savings_deposit_withdraw_flow() {
    let s = setup();
    let vault = SavingsVaultContractClient::new(
        &s.env,
        &s.env.register_contract(None, SavingsVaultContract),
    );
    vault.initialize(&s.usdc.address);

    let user = Address::generate(&s.env);
    s.usdc_admin.mint(&user, &5_000);

    let unlock = s.env.ledger().timestamp() + 3_600;
    vault.deposit(&user, &5_000, &unlock);
    assert_eq!(vault.get_balance(&user), 5_000);
    assert_eq!(s.usdc.balance(&user), 0);

    s.env.ledger().with_mut(|l| l.timestamp = unlock + 1);
    vault.withdraw(&user, &5_000);
    assert_eq!(vault.get_balance(&user), 0);
    assert_eq!(s.usdc.balance(&user), 5_000);
}

/// Snapshot the USDC balance of every party so tests can assert conservation of funds.
fn balances(s: &System, parties: &[&Address]) -> Vec<i128> {
    parties.iter().map(|p| s.usdc.balance(p)).collect()
}

#[test]
fn agent_escrow_payout_fee_insurance_flow() {
    let s = setup();
    let agent_escrow = AgentEscrowContractClient::new(
        &s.env,
        &s.env.register_contract(None, AgentEscrowContract),
    );
    agent_escrow.initialize(&s.admin, &s.usdc.address, &s.fees.address);

    let (sender, recipient, agent) = (
        Address::generate(&s.env),
        Address::generate(&s.env),
        Address::generate(&s.env),
    );
    s.usdc_admin.mint(&sender, &20_000);

    let parties = [&sender, &recipient, &agent, &s.fees.address, &agent_escrow.address];
    let before = balances(&s, &parties);

    // Create the remittance escrow; funds are held by the agent-escrow contract.
    let id = agent_escrow.create_escrow(&sender, &recipient, &agent, &10_000, &200);
    assert_eq!(s.usdc.balance(&agent_escrow.address), 10_000);

    // Agent confirms the payout; fee accumulates and an insurance contribution is taken.
    agent_escrow.confirm_payout(&agent, &id);
    assert!(agent_escrow.get_accumulated_fees() > 0);
    assert!(agent_escrow.get_insurance_contribution() > 0);

    // Insurance payout releases the insured portion to the recipient.
    agent_escrow.insurance_payout(&s.admin, &id);
    assert!(s.usdc.balance(&recipient) > 0);

    // No funds are created or lost: the sum of all parties is unchanged.
    let after = balances(&s, &parties);
    assert_eq!(before.iter().sum::<i128>(), after.iter().sum::<i128>());
    assert_eq!(s.usdc.balance(&agent_escrow.address), 0);
}

#[test]
fn multisig_executes_fee_distributor_withdraw() {
    let s = setup();
    let multisig = MultisigApprovalContractClient::new(
        &s.env,
        &s.env.register_contract(None, MultisigApprovalContract),
    );
    let (signer_a, signer_b, signer_c) = (
        Address::generate(&s.env),
        Address::generate(&s.env),
        Address::generate(&s.env),
    );
    let signers = soroban_sdk::vec![&s.env, signer_a.clone(), signer_b.clone(), signer_c.clone()];
    multisig.initialize(&s.admin, &signers, &2);

    // The multisig becomes the admin of the fee distributor.
    s.fees.propose_admin(&s.admin, &multisig.address);
    s.fees.accept_admin(&multisig.address);

    let payer = Address::generate(&s.env);
    s.usdc_admin.mint(&payer, &1_000);
    s.fees.deposit_fee(&payer, &100);

    let parties = [&payer, &s.fees.address, &multisig.address];
    let before = balances(&s, &parties);

    // Two-of-three signers approve the withdrawal proposal.
    let proposal = multisig.propose(&signer_a, &s.fees.address, &100);
    multisig.approve(&signer_b, &proposal);
    multisig.execute(&proposal);

    let after = balances(&s, &parties);
    assert_eq!(before.iter().sum::<i128>(), after.iter().sum::<i128>());
    assert_eq!(s.usdc.balance(&s.fees.address), 0);
    assert_eq!(s.usdc.balance(&multisig.address), 100);
}

#[test]
fn loyalty_redeem_respects_kyc_gate() {
    let s = setup();
    let loyalty = LoyaltyTokenContractClient::new(
        &s.env,
        &s.env.register_contract(None, LoyaltyTokenContract),
    );
    loyalty.initialize(&s.admin);
    loyalty.set_kyc_contract(&s.admin, &s.kyc.address);

    let user = Address::generate(&s.env);
    let parties = [&user, &loyalty.address];
    let before = balances(&s, &parties);

    // Without a valid attestation the redeem is rejected by the KYC gate.
    loyalty.mint(&s.admin, &user, &500);
    assert!(loyalty.try_redeem(&user, &100).is_err());

    // Once attested, the redeem succeeds and the KYC check is consulted.
    s.kyc.attest(&s.admin, &user, &Bytes::from_slice(&s.env, b"kyc-hash"));
    assert!(s.kyc.is_valid_and_unexpired(&user));
    loyalty.redeem(&user, &100);
    assert_eq!(loyalty.balance(&user), 400);

    let after = balances(&s, &parties);
    assert_eq!(before.iter().sum::<i128>(), after.iter().sum::<i128>());
}

#[test]
fn escrow_dispute_vote_finalize_close_flow() {
    let s = setup();
    let (sender, recipient, agent) = (
        Address::generate(&s.env),
        Address::generate(&s.env),
        Address::generate(&s.env),
    );
    s.usdc_admin.mint(&sender, &10_000);

    let parties = [&sender, &recipient, &agent, &s.escrow.address, &s.dispute.address];
    let before = balances(&s, &parties);

    let id = s.escrow.create_escrow(&sender, &recipient, &agent, &10_000, &200);
    s.escrow.dispute_escrow(&sender, &id);

    // Arbitrators vote, then the resolution is finalized after the challenge period.
    let did = s.dispute.open_dispute(&sender, &sender, &recipient, &10_000);
    s.dispute.cast_vote(&s.arbitrator, &did, &true);
    s.env.ledger().with_mut(|l| l.timestamp += 86_400);
    s.dispute.finalize_resolution(&s.arbitrator, &did);

    // Closing the disputed escrow releases the funds to the winner.
    s.escrow.close_disputed_escrow(&s.admin, &id, &true);
    assert_eq!(s.usdc.balance(&recipient), 10_000);

    let after = balances(&s, &parties);
    assert_eq!(before.iter().sum::<i128>(), after.iter().sum::<i128>());
    assert_eq!(s.usdc.balance(&s.escrow.address), 0);
}

#[test]
fn kyc_expiry_blocks_escrow_creation() {
    let s = setup();
    s.escrow.set_kyc_contract(&s.admin, &s.kyc.address);
    s.escrow.set_kyc_required(&s.admin, &true);

    let (sender, recipient, agent) = (
        Address::generate(&s.env),
        Address::generate(&s.env),
        Address::generate(&s.env),
    );
    s.usdc_admin.mint(&sender, &10_000);

    let parties = [&sender, &recipient, &agent, &s.escrow.address];
    let before = balances(&s, &parties);

    s.kyc.attest(&s.admin, &sender, &Bytes::from_slice(&s.env, b"kyc-hash"));
    assert!(s.kyc.is_valid_and_unexpired(&sender));

    // Move time forward past the attestation's expiry.
    s.env.ledger().with_mut(|l| l.timestamp += 365 * 86_400);
    assert!(!s.kyc.is_valid_and_unexpired(&sender));

    // Escrow creation is now rejected because KYC is required and expired.
    assert!(s.escrow.try_create_escrow(&sender, &recipient, &agent, &10_000, &200).is_err());

    let after = balances(&s, &parties);
    assert_eq!(before, after);
}
