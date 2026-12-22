//! Typed errors for the kyc-attestation contract.
//!
//! Discriminants are stable: never renumber or reuse a code. Mirrored in
//! `backend/src/config/contractErrors.json` under `kycAttestation.codes`.

use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// A batch revocation has more than `MAX_BATCH_SIZE` entries.
    BatchTooLarge = 1,
}
