# Dispute Resolution Contract

The dispute resolution contract provides a decentralized mechanism for resolving disputes between parties. It supports filing disputes, casting votes, appealing decisions, and claiming funds after expiry.

## Overview

- **Open a dispute**: A party (`opener`) locks `amount + filing_fee` into the contract. The opener may be either the `sender` or the `recipient` of the underlying payment.
- **Voting**: Designated voters cast votes to resolve the dispute.
- **Appeals**: Either party may appeal a resolution by paying an appeal fee.
- **Expiry**: If a dispute is not resolved within the expiry window, the locked funds can be reclaimed.

## Funds Ownership

Because `open_dispute` pulls `amount + filing_fee` from the `opener`, the contract records the depositor explicitly in the `Dispute` struct as `funds_owner`.

- `funds_owner` is set to the `opener` at dispute creation time.
- On expiry, `claim_expired` refunds `dispute.amount` to `dispute.funds_owner` and is callable by the funds owner.
- This ensures that a recipient who opens a dispute in good faith cannot lose their locked funds to the sender simply because the dispute expired unresolved.

### Decision on free-form disputes

Free-form disputes (not linked to an escrow or payment ID) remain allowed. The `sender`, `recipient`, and `amount` arguments are supplied by the opener and are not verified against an on-chain payment. This is intentional: the contract is a general-purpose dispute resolution primitive, and callers who need payment binding should use `open_escrow_dispute`, which verifies the dispute against the escrow contract.

## Escrow disputes and the payout agent

`open_escrow_dispute(escrow_contract, escrow_id, sender, recipient, agent, amount, payout_confirmed)`
is called only by the registered escrow contract. Escrow funds are released to
the **agent**, who pays the recipient in fiat off-chain, so the agent is a party
to the dispute (#1366):

- The agent may `submit_evidence` (read back with `get_agent_evidence`) and `appeal`.
- The arbitrator may award the funds to the agent with `resolve_dispute_for_agent`;
  the super-arbitrator with `resolve_appeal_for_agent`. The dispute then ends in
  `ResolvedForAgent`. The multi-arbitrator panel (`cast_vote`) still votes only
  for sender or recipient.
- `payout_confirmed` (see `is_payout_confirmed`) records whether the agent had
  confirmed delivery. If so and the dispute expires unresolved, only the agent
  may `claim_expired`, and the funds go to the agent (`DisputeExpiredToAgent`
  event). Otherwise the sender is refunded as usual.
- `get_dispute_agent` returns the agent (`None` for free-form disputes).
- `escrow_id` is stored with the dispute. Every settlement path
  (`finalize_resolution`, `resolve_appeal*`, `cast_vote` quorum,
  `claim_expired`) pays the winner and then calls the escrow's
  `close_disputed_escrow(escrow_id, winner)` so the escrow leaves
  `UnderDispute` (#1367).

## Conflict of interest (SC-207)

An arbitrator who is a party to a dispute (its sender, recipient or escrow
agent) may not decide it. `cast_vote`, `resolve_dispute*` and `resolve_appeal*`
panic with `arbitrator is a party to this dispute` for such a caller.

- Conflicted panel members are recused: `ArbitratorRecused { dispute_id, arbitrator }`
  is emitted when the dispute is opened, and they are excluded from the
  quorum denominator in `cast_vote`.
- If the single arbitrator is conflicted, the dispute is decided by the panel
  (`cast_vote`).
- If the super-arbitrator is conflicted, the admin escalates with
  `assign_substitute_super_arbitrator(admin, dispute_id, substitute)`, which
  lets a non-conflicted substitute call `resolve_appeal*` for that dispute only
  (`SubstituteSuperArbAssigned` event). It panics if the super-arbitrator is not
  actually conflicted or if the substitute is a party.

## Storage & TTL

Soroban persistent entries expire unless their TTL is extended. The contract bumps
instance storage on every entry point and extends the TTL of each persistent
per-record key on every write (and on reads where economical), so records stay
alive as long as they are touched within the TTL window.

| Key | Storage type | TTL policy |
|---|---|---|
| `Admin` | Instance | Bumped on every entry point (`bump_instance`) |
| `Arbitrator` | Instance | Bumped on every entry point (`bump_instance`) |
| `SuperArbitrator` | Instance | Bumped on every entry point (`bump_instance`) |
| `FilingFee` | Instance | Bumped on every entry point (`bump_instance`) |
| `EscrowContract` | Instance | Bumped on every entry point (`bump_instance`) |
| `DisputeCounter` | Instance | Bumped on every entry point (`bump_instance`) |
| `Dispute(id)` | Persistent | Extended on every write (`open_dispute`, `submit_evidence`, `cast_vote`, `finalize_resolution`, `resolve_appeal*`, `claim_expired`) and on reads; threshold `TTL_THRESHOLD`, extend-to `TTL_EXTEND_TO` |
| `Evidence(id, index)` | Persistent | Extended on every write (`submit_evidence`) and on reads (`get_evidence`, `get_agent_evidence`) |
| `Vote(id, arbitrator)` | Persistent | Extended on every write (`cast_vote`) |
| `Panel(id)` | Persistent | Extended on every write (`add_panel_arbitrator`, `remove_panel_arbitrator`) and on reads |
| `Appeal(id)` | Persistent | Extended on every write (`appeal`) and on reads |
| `SubstituteSuperArb(id)` | Persistent | Extended on every write (`assign_substitute_super_arbitrator`) and on reads |

Anyone may call the contract's `extend_ttl` helper to keep a dispute and its
associated records alive without mutating state.

## API

### `open_dispute(opener, sender, recipient, amount)`

Opens a new dispute. Transfers `amount + filing_fee` from `opener` into the contract and records `funds_owner = opener`.

### `claim_expired(dispute_id)`

Refunds `dispute.amount` to `dispute.funds_owner` when the dispute has expired without resolution. Callable by the funds owner.

### `finalize_resolution(dispute_id)` / `resolve_appeal(dispute_id)` / `cast_vote(dispute_id, vote)`

Resolve the dispute according to the panel's decision. Payouts follow the recorded `funds_owner` attribution so that funds cannot leak to a party that did not supply them.

## Errors

Every failure is a typed `Error` (`src/errors.rs`) raised with `panic_with_error!`, so clients see `Error(Contract, #N)`. Codes are stable and are never renumbered or reused; new variants are appended. The backend maps them in `backend/src/config/contractErrors.json` → `disputeResolution.codes`.

| Code | Variant | Meaning |
|---|---|---|
| 1 | `AlreadyInitialized` | Contract is already initialized |
| 2 | `NotInitialized` | Contract has not been initialized |
| 3 | `InvalidAmount` | Amount must be positive |
| 4 | `NotParty` | Caller is not the sender, recipient or agent of the dispute |
| 5 | `InsufficientFilingFee` | Balance does not cover the filing fee |
| 6 | `InsufficientBalance` | Balance does not cover amount plus filing fee |
| 7 | `EvidenceTooLarge` | Evidence URI exceeds the maximum size |
| 8 | `EvidenceLimitReached` | Party already submitted the maximum evidence items |
| 9 | `DisputeNotOpen` | Dispute is not in the Open state |
| 10 | `DeadlinePassed` | Dispute deadline has passed |
| 11 | `NotArbitrator` | Caller is not the arbitrator |
| 12 | `NotSuperArbitrator` | Caller is not the super arbitrator |
| 13 | `ArbitratorIsParty` | Arbitrator is a party to the dispute |
| 14 | `AppealAlreadyFiled` | An appeal was already filed |
| 15 | `NotInAppealWindow` | Dispute is not in the appeal window |
| 16 | `AppealWindowClosed` | Appeal window has closed |
| 17 | `AppealWindowOpen` | Appeal window has not closed yet |
| 18 | `NotUnderAppeal` | Dispute is not under appeal |
| 19 | `NoAgent` | Dispute has no payout agent |
| 20 | `EscrowContractNotRegistered` | Caller is not the registered escrow contract |
| 21 | `NotAdmin` | Caller is not the admin |
| 22 | `NotAwaitingFinalization` | Dispute is not awaiting finalization |
| 23 | `NotDisputeAgent` | Caller is not the dispute's agent |
| 24 | `NotDisputeSender` | Caller is not the dispute's sender |
| 25 | `DeadlineNotElapsed` | Resolution deadline has not elapsed |
| 26 | `FilingFeeTooHigh` | Filing fee exceeds 50 USDC |
| 27 | `NotPendingArbitrator` | Caller is not the pending arbitrator |
| 28 | `DisputeAlreadySettled` | Dispute is already settled |
| 29 | `SuperArbitratorNotParty` | Super arbitrator is not conflicted on this dispute |
| 30 | `NotPanelArbitrator` | Caller is not a registered panel arbitrator |
| 31 | `AlreadyVoted` | Arbitrator has already voted |
| 32 | `PanelFull` | Arbitrator panel is full (max 7) |
| 33 | `ArbitratorAlreadyInPanel` | Arbitrator is already in the panel |
| 34 | `ArbitratorNotInPanel` | Arbitrator is not in the panel |
| 35 | `InvalidQuorum` | Quorum must be between 1 and 10000 bps |
