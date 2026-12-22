//! Typed errors for the dispute-resolution contract (#1599).
//!
//! Discriminants are stable: never renumber or reuse a code. Add new
//! variants at the end. Mirrored in `backend/src/config/contractErrors.json`
//! under `disputeResolution.codes`.

use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// Contract is already initialized.
    AlreadyInitialized = 1,
    /// Contract has not been initialized.
    NotInitialized = 2,
    /// Amount must be positive.
    InvalidAmount = 3,
    /// Caller is not the sender, recipient or agent of the dispute.
    NotParty = 4,
    /// Balance does not cover the filing fee.
    InsufficientFilingFee = 5,
    /// Balance does not cover amount plus filing fee.
    InsufficientBalance = 6,
    /// Evidence URI exceeds the maximum size.
    EvidenceTooLarge = 7,
    /// Party already submitted the maximum evidence items.
    EvidenceLimitReached = 8,
    /// Dispute is not in the Open state.
    DisputeNotOpen = 9,
    /// Dispute deadline has passed.
    DeadlinePassed = 10,
    /// Caller is not the arbitrator.
    NotArbitrator = 11,
    /// Caller is not the super arbitrator.
    NotSuperArbitrator = 12,
    /// Arbitrator is a party to the dispute.
    ArbitratorIsParty = 13,
    /// An appeal was already filed.
    AppealAlreadyFiled = 14,
    /// Dispute is not in the appeal window.
    NotInAppealWindow = 15,
    /// Appeal window has closed.
    AppealWindowClosed = 16,
    /// Appeal window has not closed yet.
    AppealWindowOpen = 17,
    /// Dispute is not under appeal.
    NotUnderAppeal = 18,
    /// Dispute has no payout agent.
    NoAgent = 19,
    /// Caller is not the registered escrow contract.
    EscrowContractNotRegistered = 20,
    /// Caller is not the admin.
    NotAdmin = 21,
    /// Dispute is not awaiting finalization.
    NotAwaitingFinalization = 22,
    /// Caller is not the dispute's agent.
    NotDisputeAgent = 23,
    /// Caller is not the dispute's sender.
    NotDisputeSender = 24,
    /// Resolution deadline has not elapsed.
    DeadlineNotElapsed = 25,
    /// Filing fee exceeds 50 USDC.
    FilingFeeTooHigh = 26,
    /// Caller is not the pending arbitrator.
    NotPendingArbitrator = 27,
    /// Dispute is already settled.
    DisputeAlreadySettled = 28,
    /// Super arbitrator is not conflicted on this dispute.
    SuperArbitratorNotParty = 29,
    /// Caller is not a registered panel arbitrator.
    NotPanelArbitrator = 30,
    /// Arbitrator has already voted.
    AlreadyVoted = 31,
    /// Arbitrator panel is full (max 7).
    PanelFull = 32,
    /// Arbitrator is already in the panel.
    ArbitratorAlreadyInPanel = 33,
    /// Arbitrator is not in the panel.
    ArbitratorNotInPanel = 34,
    /// Quorum must be between 1 and 10000 bps.
    InvalidQuorum = 35,
}
