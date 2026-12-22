/**
 * Quorum-gated admin operations (issue #1642).
 *
 * High-value operations (clawback, and issuance at or above
 * MULTISIG_ISSUANCE_THRESHOLD) are opened as proposals on the multisig-approval
 * contract instead of running immediately. They execute only after the contract
 * reports quorum and the signatures of distinct linked admins are on record.
 */
const crypto = require('crypto');
const StellarSdk = require('@stellar/stellar-sdk');
const db = require('../db');
const audit = require('../services/audit');
const multisig = require('../services/multisig');
const stellar = require('../services/stellar');
const logger = require('../utils/logger');

const SIGNER_LINK_DOMAIN = 'AFRIPAY_SIGNER_LINK:';
const MIRRORED_CHAIN_STATUS = { Expired: 'expired', Cancelled: 'cancelled', Rejected: 'rejected' };
const LIST_STATUSES = ['proposing', 'pending', 'approved', 'executing', 'executed', 'rejected', 'expired', 'cancelled', 'failed'];

/** Convert a decimal amount string (max 7 dp) to stroops. Throws 400 on malformed input. */
function toStroops(amount) {
  const str = String(amount);
  if (!/^\d+(\.\d{1,7})?$/.test(str)) {
    throw Object.assign(new Error('amount must be a positive decimal with at most 7 decimal places'), { status: 400 });
  }
  const [whole, frac = ''] = str.split('.');
  return BigInt(whole) * 10000000n + BigInt(frac.padEnd(7, '0'));
}

/**
 * Issuance needs quorum at or above the threshold. Fails closed: if the threshold
 * is not configured, every issuance is treated as high-value.
 */
function issuanceRequiresApproval(amount) {
  const threshold = parseFloat(process.env.MULTISIG_ISSUANCE_THRESHOLD);
  return !Number.isFinite(threshold) || Number(amount) >= threshold;
}

/** Signatures travel as 128 hex characters (64 raw ed25519 bytes). */
function parseSignature(value) {
  return typeof value === 'string' && /^[0-9a-fA-F]{128}$/.test(value) ? Buffer.from(value, 'hex') : null;
}

function verifySignature(publicKey, message, signature) {
  try {
    return StellarSdk.Keypair.fromPublicKey(publicKey).verify(message, signature);
  } catch {
    return false;
  }
}

function signerLinkChallenge(userId) {
  return crypto.createHash('sha256').update(`${SIGNER_LINK_DOMAIN}${userId}`).digest();
}

async function findProposal(id) {
  const { rows } = await db.query('SELECT * FROM multisig_proposals WHERE id = $1', [id]);
  return rows[0] || null;
}

async function linkedSigner(userId) {
  const { rows } = await db.query('SELECT signer_address FROM admin_signers WHERE user_id = $1', [userId]);
  return rows[0]?.signer_address || null;
}

async function setStatus(id, status, extra = {}) {
  await db.query(
    `UPDATE multisig_proposals SET status = $2, last_error = $3, updated_at = NOW() WHERE id = $1`,
    [id, status, extra.lastError || null]
  );
}

/**
 * Open a proposal for a high-value operation and return the DB row id.
 * The service wallet is the on-chain proposer; the requesting admin is recorded locally.
 */
async function createProposal(req, { operation, payload, amount, description, recipient }) {
  if (!process.env.MULTISIG_APPROVAL_CONTRACT_ID) {
    throw Object.assign(new Error('Multisig approval is not configured; high-value operations are unavailable'), { status: 503 });
  }
  const stroops = toStroops(amount);

  const { rows } = await db.query(
    `INSERT INTO multisig_proposals (operation, payload, amount, status, proposed_by)
     VALUES ($1, $2, $3, 'proposing', $4) RETURNING id`,
    [operation, JSON.stringify(payload), amount, req.user.userId]
  );
  const id = rows[0].id;

  let chainProposalId;
  try {
    const { transactionHash, proposalId } = await multisig.propose({ description, amount: stroops, recipient });
    const chain = await multisig.getProposal(proposalId);
    chainProposalId = proposalId;
    await db.query(
      `UPDATE multisig_proposals
          SET status = 'pending', chain_proposal_id = $2, propose_tx_hash = $3, expires_at = $4, updated_at = NOW()
        WHERE id = $1`,
      [id, proposalId, transactionHash, chain.expiresAt]
    );
    await audit.auditLog(req, 'multisig_proposed', {
      type: 'multisig_proposal',
      id,
      newValue: { operation, amount: String(amount), chain_proposal_id: proposalId, transaction_hash: transactionHash },
    });
  } catch (err) {
    await setStatus(id, 'failed', { lastError: err.message });
    throw err;
  }

  return { proposal_id: id, chain_proposal_id: chainProposalId, status: 'pending' };
}

/** Bring a DB row in line with the contract. Listing and approval call this so the mirror stays current. */
async function syncChainStatus(row) {
  if (row.chain_proposal_id == null || row.status !== 'pending') return row;
  const chain = await multisig.getProposal(row.chain_proposal_id);
  let next = null;
  if (chain.status === 'Executed') next = 'approved';
  else if (MIRRORED_CHAIN_STATUS[chain.status]) next = MIRRORED_CHAIN_STATUS[chain.status];
  if (!next) return row;
  await setStatus(row.id, next);
  return { ...row, status: next };
}

/** GET /api/admin/approvals */
async function listApprovals(req, res, next) {
  try {
    const status = req.query.status || null;
    if (status && !LIST_STATUSES.includes(status)) {
      return res.status(400).json({ error: `status must be one of: ${LIST_STATUSES.join(', ')}` });
    }
    const { rows } = await db.query(
      `SELECT p.*,
              (SELECT COUNT(*)::int FROM multisig_proposal_signatures s WHERE s.proposal_id = p.id) AS approval_count
         FROM multisig_proposals p
        WHERE ($1::text IS NULL OR p.status = $1)
        ORDER BY p.created_at DESC
        LIMIT 50`,
      [status]
    );
    const data = await Promise.all(rows.map((row) =>
      syncChainStatus(row).catch((err) => {
        logger.warn('multisig status sync failed', { proposalId: row.id, error: err.message });
        return row;
      })
    ));
    res.json({ data });
  } catch (err) {
    next(err);
  }
}

/** POST /api/admin/approvals/:id/approve — body: { signature } over the proposal hash, by the caller's linked key. */
async function approveProposal(req, res, next) {
  try {
    const row = await findProposal(req.params.id);
    if (!row) return res.status(404).json({ error: 'Proposal not found' });
    if (row.status !== 'pending') return res.status(409).json({ error: `Proposal is ${row.status}` });
    if (row.expires_at && new Date(row.expires_at) <= new Date()) {
      await setStatus(row.id, 'expired');
      return res.status(410).json({ error: 'Proposal has expired' });
    }

    const signer = await linkedSigner(req.user.userId);
    if (!signer) return res.status(403).json({ error: 'Link a Stellar signer address before approving' });

    const signature = parseSignature(req.body?.signature);
    if (!signature) return res.status(400).json({ error: 'signature must be 128 hex characters' });

    // The signature must verify against the caller's own linked key. There is no signer field
    // in the request, so an admin cannot approve as another admin.
    const hash = await multisig.getProposalHash(row.chain_proposal_id);
    if (!verifySignature(signer, hash, signature)) {
      return res.status(400).json({ error: 'Signature does not verify against your linked signer address' });
    }

    try {
      await db.query(
        `INSERT INTO multisig_proposal_signatures (proposal_id, user_id, signer_address, signature)
         VALUES ($1, $2, $3, $4)`,
        [row.id, req.user.userId, signer, signature.toString('hex')]
      );
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'You have already approved this proposal' });
      throw err;
    }
    await audit.auditLog(req, 'multisig_approved', {
      type: 'multisig_proposal', id: row.id, newValue: { signer_address: signer },
    });

    const { rows: sigs } = await db.query(
      'SELECT signer_address, signature FROM multisig_proposal_signatures WHERE proposal_id = $1',
      [row.id]
    );

    // Submit on-chain once the contract accepts the collected weight. Below quorum the contract
    // rejects and the proposal stays pending; that is expected, so it is logged, not returned as an error.
    let quorumTx = null;
    try {
      const result = await multisig.executeWithSignatures(
        row.chain_proposal_id,
        sigs.map((s) => ({ signer: s.signer_address, signature: Buffer.from(s.signature, 'hex') }))
      );
      quorumTx = result.transactionHash;
    } catch (err) {
      logger.info('multisig proposal not executed on-chain yet', { proposalId: row.id, reason: err.message });
    }

    if (quorumTx) {
      await db.query(
        `UPDATE multisig_proposals SET status = 'approved', approve_tx_hash = $2, updated_at = NOW() WHERE id = $1`,
        [row.id, quorumTx]
      );
      await audit.auditLog(req, 'multisig_quorum_reached', {
        type: 'multisig_proposal', id: row.id, newValue: { transaction_hash: quorumTx, approvals: sigs.length },
      });
    }

    res.status(quorumTx ? 200 : 202).json({
      proposal_id: row.id,
      status: quorumTx ? 'approved' : 'pending',
      approvals: sigs.length,
      quorum_reached: Boolean(quorumTx),
      transaction_hash: quorumTx,
    });
  } catch (err) {
    next(err);
  }
}

/** POST /api/admin/approvals/:id/reject — any linked admin can veto a pending proposal. */
async function rejectProposal(req, res, next) {
  try {
    const row = await findProposal(req.params.id);
    if (!row) return res.status(404).json({ error: 'Proposal not found' });
    if (row.status !== 'pending') return res.status(409).json({ error: `Proposal is ${row.status}` });
    const signer = await linkedSigner(req.user.userId);
    if (!signer) return res.status(403).json({ error: 'Link a Stellar signer address before rejecting' });

    await db.query(
      `UPDATE multisig_proposals SET status = 'rejected', rejected_by = $2, updated_at = NOW() WHERE id = $1`,
      [row.id, req.user.userId]
    );
    await audit.auditLog(req, 'multisig_rejected', {
      type: 'multisig_proposal', id: row.id, newValue: { signer_address: signer },
    });
    res.json({ proposal_id: row.id, status: 'rejected' });
  } catch (err) {
    next(err);
  }
}

/** Perform the underlying operation for an approved proposal. Returns the Stellar transaction hash. */
async function runOperation(row) {
  const p = row.payload;
  if (row.operation === 'clawback') {
    const issuerPublicKey = process.env.ISSUER_PUBLIC_KEY;
    const encryptedIssuerSecretKey = process.env.ISSUER_ENCRYPTED_SECRET_KEY;
    if (!issuerPublicKey || !encryptedIssuerSecretKey) {
      throw Object.assign(new Error('Issuer credentials not configured'), { status: 500 });
    }
    const { transactionHash } = await stellar.clawbackAsset({
      issuerPublicKey,
      encryptedIssuerSecretKey,
      fromPublicKey: p.from,
      asset: p.asset,
      amount: p.amount,
    });
    return transactionHash;
  }
  if (row.operation === 'issue') {
    const result = await stellar.issueAsset(p.recipient, p.amount);
    const hash = result.hash || result.transactionHash;
    await db.query(
      `INSERT INTO transactions (sender_wallet, recipient_wallet, amount, asset, status, tx_hash, type)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [process.env.AFRI_DISTRIBUTION_PUBLIC, p.recipient, p.amount, 'AFRI', 'completed', hash, 'issuance']
    );
    return hash;
  }
  throw Object.assign(new Error(`Unsupported multisig operation: ${row.operation}`), { status: 500 });
}

/** POST /api/admin/approvals/:id/execute — runs the operation once the contract shows Executed. */
async function executeProposal(req, res, next) {
  try {
    const row = await findProposal(req.params.id);
    if (!row) return res.status(404).json({ error: 'Proposal not found' });
    if (row.status !== 'approved') return res.status(409).json({ error: `Proposal is ${row.status}` });

    const chain = await multisig.getProposal(row.chain_proposal_id);
    if (chain.status !== 'Executed') {
      return res.status(409).json({ error: `Proposal is ${chain.status} on-chain; quorum not reached` });
    }

    // Claim the row so a double-click or a retry cannot run the operation twice.
    const { rows: claimed } = await db.query(
      `UPDATE multisig_proposals SET status = 'executing', executed_by = $2, updated_at = NOW()
        WHERE id = $1 AND status = 'approved' RETURNING *`,
      [row.id, req.user.userId]
    );
    if (!claimed[0]) return res.status(409).json({ error: 'Proposal is already being executed' });

    let transactionHash;
    try {
      transactionHash = await runOperation(claimed[0]);
    } catch (err) {
      // Back to 'approved' so it can be retried. The on-chain proposal stays Executed.
      await setStatus(row.id, 'approved', { lastError: err.message });
      await audit.auditLog(req, 'multisig_execution_failed', {
        type: 'multisig_proposal', id: row.id, newValue: { operation: row.operation, error: err.message },
      });
      throw err;
    }

    await db.query(
      `UPDATE multisig_proposals SET status = 'executed', operation_tx_hash = $2, updated_at = NOW() WHERE id = $1`,
      [row.id, transactionHash]
    );
    await audit.auditLog(req, 'multisig_executed', {
      type: 'multisig_proposal',
      id: row.id,
      newValue: { operation: row.operation, transaction_hash: transactionHash },
    });

    res.json({ proposal_id: row.id, status: 'executed', transaction_hash: transactionHash });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/admin/approvals/signer — link the caller to a Stellar signer address.
 * Proof of possession: `signature` must be the ed25519 signature of signerLinkChallenge(userId).
 */
async function linkSigner(req, res, next) {
  try {
    const signerAddress = req.body?.signer_address;
    if (!StellarSdk.StrKey.isValidEd25519PublicKey(signerAddress)) {
      return res.status(400).json({ error: 'signer_address must be a valid Stellar account address' });
    }
    const signature = parseSignature(req.body?.signature);
    if (!signature) return res.status(400).json({ error: 'signature must be 128 hex characters' });
    if (!verifySignature(signerAddress, signerLinkChallenge(req.user.userId), signature)) {
      return res.status(400).json({ error: 'Signature does not prove control of signer_address' });
    }

    try {
      await db.query(
        `INSERT INTO admin_signers (user_id, signer_address) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET signer_address = EXCLUDED.signer_address, linked_at = NOW()`,
        [req.user.userId, signerAddress]
      );
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'Signer address is already linked to another admin' });
      throw err;
    }
    await audit.auditLog(req, 'admin_signer_linked', { type: 'admin_signer', id: req.user.userId, newValue: { signer_address: signerAddress } });

    res.json({ user_id: req.user.userId, signer_address: signerAddress });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  toStroops,
  issuanceRequiresApproval,
  createProposal,
  listApprovals,
  approveProposal,
  rejectProposal,
  executeProposal,
  linkSigner,
};
