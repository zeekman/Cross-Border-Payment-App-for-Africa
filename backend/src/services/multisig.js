/**
 * Client for the `multisig-approval` Soroban contract (issue #1642).
 *
 * Admins never hand the backend their keys. Approval works like this:
 *   1. propose()             — the service wallet (a registered approver) opens a proposal.
 *   2. admin signs           — each admin signs getProposalHash() with their linked key, off-chain.
 *   3. executeWithSignatures — the backend submits the collected signatures; the contract
 *                              verifies each one and marks the proposal Executed once weight >= quorum.
 *   4. the admin endpoint performs the underlying operation only after getProposal() reports Executed.
 *
 * Required env vars:
 *   MULTISIG_APPROVAL_CONTRACT_ID — deployed contract address
 *   SERVICE_ENCRYPTED_SECRET_KEY  — AES-encrypted secret of the service wallet (must be a contract approver)
 *   SOROBAN_RPC_URL               — Soroban RPC endpoint
 */

const StellarSdk = require('@stellar/stellar-sdk');
const { toApiError } = require('../utils/sorobanErrors');
const { decryptAesCbc } = require('../utils/symmetricEncryption');
const { networkPassphrase, getRpc, waitForSorobanTx } = require('../config/soroban');

function contractId() {
  const id = process.env.MULTISIG_APPROVAL_CONTRACT_ID;
  if (!id) {
    throw Object.assign(new Error('MULTISIG_APPROVAL_CONTRACT_ID is not configured'), { status: 503 });
  }
  return id;
}

function serviceKeypair() {
  const encrypted = process.env.SERVICE_ENCRYPTED_SECRET_KEY;
  if (!encrypted) {
    throw Object.assign(new Error('SERVICE_ENCRYPTED_SECRET_KEY is not configured'), { status: 503 });
  }
  return StellarSdk.Keypair.fromSecret(decryptAesCbc(encrypted));
}

/** Simulate a read-only contract call. No signature or fee is needed. */
async function simulateRead(method, args = []) {
  const rpc = getRpc();
  // Throwaway source account: simulation does not check sequence numbers or signatures.
  const source = new StellarSdk.Account(StellarSdk.Keypair.random().publicKey(), '0');
  const tx = new StellarSdk.TransactionBuilder(source, { fee: StellarSdk.BASE_FEE, networkPassphrase })
    .addOperation(new StellarSdk.Contract(contractId()).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await rpc.simulateTransaction(tx);
  if (StellarSdk.SorobanRpc.Api.isSimulationError(sim)) {
    throw Object.assign(new Error(`${method} simulation failed`), { status: 502, rawDiagnostic: sim.error });
  }
  return sim.result?.retval ? StellarSdk.scValToNative(sim.result.retval) : null;
}

/** Submit a state-changing call signed by the service wallet. */
async function invoke(method, args) {
  const keypair = serviceKeypair();
  const rpc = getRpc();
  const account = await rpc.getAccount(keypair.publicKey());
  const tx = new StellarSdk.TransactionBuilder(account, { fee: StellarSdk.BASE_FEE, networkPassphrase })
    .addOperation(new StellarSdk.Contract(contractId()).call(method, ...args))
    .setTimeout(30)
    .build();

  const prepared = await rpc.prepareTransaction(tx);
  prepared.sign(keypair);

  const result = await rpc.sendTransaction(prepared);
  if (result.status === 'ERROR') throw toApiError(result, 'multisig');

  const response = await waitForSorobanTx(rpc, result);
  if (response.status !== 'SUCCESS') throw toApiError(response, 'multisig');

  return {
    transactionHash: result.hash,
    returnValue: response.returnValue ? StellarSdk.scValToNative(response.returnValue) : null,
  };
}

/** Contract status is a unit enum; normalise `['Executed']`, `{ tag }` or `'Executed'` to a string. */
function statusName(raw) {
  if (Array.isArray(raw)) return String(raw[0]);
  if (raw && typeof raw === 'object' && 'tag' in raw) return String(raw.tag);
  return String(raw);
}

/**
 * Open a proposal. `amount` is in stroops (i128). Returns the on-chain proposal id.
 * The service wallet is the on-chain proposer; the admin who requested it is recorded in our DB.
 */
async function propose({ description, amount, recipient }) {
  const service = serviceKeypair();
  const { transactionHash, returnValue } = await invoke('propose_transaction', [
    StellarSdk.nativeToScVal(service.publicKey(), { type: 'address' }),
    StellarSdk.nativeToScVal(description, { type: 'string' }),
    StellarSdk.nativeToScVal(BigInt(amount), { type: 'i128' }),
    StellarSdk.nativeToScVal(recipient, { type: 'address' }),
  ]);
  return { transactionHash, proposalId: Number(returnValue) };
}

/** Read a proposal and normalise its fields. */
async function getProposal(proposalId) {
  const raw = await simulateRead('get_proposal', [
    StellarSdk.nativeToScVal(BigInt(proposalId), { type: 'u64' }),
  ]);
  return {
    proposer: raw.proposer,
    recipient: raw.recipient,
    description: raw.description,
    amount: BigInt(raw.amount),
    approvals: Number(raw.approvals),
    rejections: Number(raw.rejections),
    status: statusName(raw.status),
    expiresAt: new Date(Number(raw.expires_at) * 1000),
  };
}

/** The 32-byte digest admins sign to approve a proposal. */
async function getProposalHash(proposalId) {
  const hash = await simulateRead('proposal_hash', [
    StellarSdk.nativeToScVal(BigInt(proposalId), { type: 'u64' }),
  ]);
  return Buffer.from(hash);
}

/**
 * Submit collected approvals. Each signature must be a 64-byte ed25519 signature over
 * getProposalHash(). The contract rejects the call with "Insufficient weight" until quorum is reached.
 *
 * @param {number} proposalId
 * @param {Array<{ signer: string, signature: Buffer }>} signatures
 */
async function executeWithSignatures(proposalId, signatures) {
  const sigVec = StellarSdk.xdr.ScVal.scvVec(
    signatures.map(({ signer, signature }) =>
      StellarSdk.xdr.ScVal.scvVec([
        StellarSdk.nativeToScVal(signer, { type: 'address' }),
        StellarSdk.xdr.ScVal.scvBytes(signature),
      ])
    )
  );
  return invoke('execute_with_signatures', [
    StellarSdk.nativeToScVal(BigInt(proposalId), { type: 'u64' }),
    sigVec,
  ]);
}

module.exports = {
  propose,
  getProposal,
  getProposalHash,
  executeWithSignatures,
  statusName,
};
