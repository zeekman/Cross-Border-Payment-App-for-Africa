/**
 * Client for the recurring-payments Soroban contract (#1641 on-chain scheduled payments).
 *
 * Authorisation model:
 *   - User-initiated calls (create / pause / resume / cancel / update) are signed with the
 *     sender's custodial key, because the contract calls sender.require_auth().
 *   - execute_payment is signed by the dedicated executor key only. It never touches a user key.
 *
 * Required env vars:
 *   RECURRING_PAYMENTS_CONTRACT_ID     — deployed contract address
 *   RECURRING_PAYMENTS_USDC_ID         — token contract that on-chain schedules pay in
 *   RECURRING_PAYMENTS_EXECUTOR_SECRET — low-privilege executor secret seed (S...)
 */
const StellarSdk = require('@stellar/stellar-sdk');
const db = require('../db');
const { networkPassphrase, getRpc, waitForSorobanTx } = require('../config/soroban');
const { toApiError } = require('../utils/sorobanErrors');
const { decryptPrivateKey } = require('./stellar');

const ONCHAIN_ASSET = 'USDC';
const STROOPS_PER_UNIT = 10000000n; // 7 decimal places
const INTERVAL_SECS = Object.freeze({ daily: 86400, weekly: 604800 });
const CONFIRMATION_TIMEOUT_MS = parseInt(process.env.SOROBAN_CONFIRMATION_TIMEOUT_MS || '30000', 10);

// Maps the contract's ScheduleStatus variants onto scheduled_payments rows.
const ROW_STATUS = Object.freeze({
  Active: 'pending',
  Paused: 'pending',
  Cancelled: 'cancelled',
  Completed: 'completed',
});

function contractId() {
  const id = process.env.RECURRING_PAYMENTS_CONTRACT_ID;
  if (!id) throw new Error('RECURRING_PAYMENTS_CONTRACT_ID is not configured');
  return id;
}

function executorKeypair() {
  const secret = process.env.RECURRING_PAYMENTS_EXECUTOR_SECRET;
  if (!secret) throw new Error('RECURRING_PAYMENTS_EXECUTOR_SECRET is not configured');
  return StellarSdk.Keypair.fromSecret(secret);
}

function intervalSecsFor(frequency) {
  const secs = INTERVAL_SECS[frequency];
  if (!secs) throw new Error(`Frequency "${frequency}" is not supported on-chain`);
  return secs;
}

// Exact decimal -> stroops conversion. Floats are never used for money.
function toStroops(amount) {
  const s = String(amount);
  if (!/^\d+(\.\d{1,7})?$/.test(s)) {
    throw new Error('Amount must be a plain decimal with at most 7 decimal places');
  }
  const [whole, frac = ''] = s.split('.');
  return BigInt(whole) * STROOPS_PER_UNIT + BigInt(frac.padEnd(7, '0'));
}

function signerFor(encryptedSecretKey) {
  return StellarSdk.Keypair.fromSecret(decryptPrivateKey(encryptedSecretKey));
}

async function signerForPublicKey(publicKey) {
  const { rows } = await db.query(
    'SELECT encrypted_secret_key FROM wallets WHERE public_key = $1',
    [publicKey]
  );
  if (!rows[0]) throw new Error(`Wallet not found for public_key ${publicKey}`);
  return signerFor(rows[0].encrypted_secret_key);
}

async function recommendedFee(rpc) {
  try {
    const stats = await rpc.getFeeStats();
    const p90 = stats?.sorobanInclusionFee?.p90;
    return p90 != null ? String(p90) : String(StellarSdk.BASE_FEE * 10);
  } catch {
    return String(StellarSdk.BASE_FEE * 10);
  }
}

// Submit a state-changing contract call and wait for a confirmed result.
async function invoke(signer, method, args) {
  const rpc = getRpc();
  const account = await rpc.getAccount(signer.publicKey());
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: await recommendedFee(rpc),
    networkPassphrase,
  })
    .addOperation(new StellarSdk.Contract(contractId()).call(method, ...args))
    .setTimeout(30)
    .build();

  // prepareTransaction simulates first; insufficient balance/allowance surfaces here.
  const prepared = await rpc.prepareTransaction(tx);
  prepared.sign(signer);

  const sent = await rpc.sendTransaction(prepared);
  if (sent.status === 'ERROR') throw toApiError(sent, 'recurring-payments');

  const response = await waitForSorobanTx(rpc, sent, { timeoutMs: CONFIRMATION_TIMEOUT_MS });
  if (response.status !== 'SUCCESS') throw toApiError(response, 'recurring-payments');

  return {
    txHash: sent.hash,
    returnValue: response.returnValue ? StellarSdk.scValToNative(response.returnValue) : null,
  };
}

// Read-only contract call via simulation. No signature or fee is needed.
async function simulateRead(method, args) {
  const rpc = getRpc();
  const source = new StellarSdk.Account(executorKeypair().publicKey(), '0');
  const tx = new StellarSdk.TransactionBuilder(source, {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase,
  })
    .addOperation(new StellarSdk.Contract(contractId()).call(method, ...args))
    .setTimeout(30)
    .build();

  const sim = await rpc.simulateTransaction(tx);
  if (sim.error || !sim.result) {
    throw new Error(`${method} simulation failed: ${sim.error || 'no result'}`);
  }
  return StellarSdk.scValToNative(sim.result.retval);
}

const addr = (a) => StellarSdk.nativeToScVal(a, { type: 'address' });
const u64 = (n) => StellarSdk.nativeToScVal(BigInt(n), { type: 'u64' });
const i128 = (n) => StellarSdk.nativeToScVal(n, { type: 'i128' });

function normalizeSchedule(raw) {
  // Unit enum variants come back from scValToNative as a one-element array.
  const status = Array.isArray(raw.status) ? raw.status[0] : raw.status;
  return {
    status: String(status),
    nextPaymentAt: new Date(Number(raw.next_payment_at) * 1000),
    executionsCompleted: Number(raw.executions_completed),
  };
}

async function getSchedule(scheduleId) {
  return normalizeSchedule(await simulateRead('get_schedule', [u64(scheduleId)]));
}

/**
 * Create an on-chain schedule. The contract's first payment is due one interval after
 * creation. Zero means "unlimited / contract default" for max_executions, grace and missed limits.
 * create_recurring_payment is used alone: authorize_recurring is a deprecated alias that would
 * create a second schedule.
 */
async function createSchedule(signer, { recipient, amount, frequency }) {
  const tokenId = process.env.RECURRING_PAYMENTS_USDC_ID;
  if (!tokenId) throw new Error('RECURRING_PAYMENTS_USDC_ID is not configured');

  const { txHash, returnValue } = await invoke(signer, 'create_recurring_payment', [
    addr(signer.publicKey()),
    addr(recipient),
    addr(tokenId),
    i128(toStroops(amount)),
    u64(intervalSecsFor(frequency)),
    u64(0),
    u64(0),
    u64(0),
  ]);
  return { scheduleId: String(returnValue), txHash };
}

function pauseSchedule(signer, scheduleId) {
  return invoke(signer, 'pause_recurring_payment', [addr(signer.publicKey()), u64(scheduleId)]);
}

function resumeSchedule(signer, scheduleId) {
  return invoke(signer, 'resume_recurring_payment', [addr(signer.publicKey()), u64(scheduleId)]);
}

function cancelSchedule(signer, scheduleId) {
  return invoke(signer, 'cancel_recurring_payment', [addr(signer.publicKey()), u64(scheduleId)]);
}

function updateAmount(signer, scheduleId, amount) {
  return invoke(signer, 'update_amount', [
    addr(signer.publicKey()),
    u64(scheduleId),
    i128(toStroops(amount)),
  ]);
}

function updateRecipient(signer, scheduleId, recipient) {
  return invoke(signer, 'update_recipient', [
    addr(signer.publicKey()),
    u64(scheduleId),
    addr(recipient),
  ]);
}

// Permissionless on-chain, but the platform calls it with its own executor key.
function executeSchedule(scheduleId) {
  const executor = executorKeypair();
  return invoke(executor, 'execute_payment', [addr(executor.publicKey()), u64(scheduleId)]);
}

/**
 * Mirror confirmed contract state into the scheduled_payments row. Only call this with
 * state read back from the chain, never with the requested change.
 */
async function syncScheduleRow(rowId, schedule, lastError = null) {
  await db.query(
    `UPDATE scheduled_payments
     SET status = $2, run_at = $3, active = $4, last_error = $5,
         claimed_at = NULL, claimed_by = NULL, updated_at = NOW()
     WHERE id = $1`,
    [
      rowId,
      ROW_STATUS[schedule.status] || 'pending',
      schedule.nextPaymentAt,
      schedule.status === 'Active',
      lastError,
    ]
  );
}

module.exports = {
  ONCHAIN_ASSET,
  intervalSecsFor,
  toStroops,
  signerFor,
  signerForPublicKey,
  getSchedule,
  createSchedule,
  pauseSchedule,
  resumeSchedule,
  cancelSchedule,
  updateAmount,
  updateRecipient,
  executeSchedule,
  syncScheduleRow,
};
