/**
 * Savings Vault Service
 *
 * Soroban client for the savings-vault contract. The contract calls
 * user.require_auth(), so deposits and withdrawals are signed by the user's own
 * keypair. Funds sit in the contract; the DB savings row only caches the vault id
 * and tx hashes.
 *
 * Required env vars:
 *   SAVINGS_VAULT_CONTRACT_ID — deployed contract address
 *   SOROBAN_RPC_URL           — Soroban RPC endpoint
 *   SAVINGS_ONCHAIN_ASSET     — asset held by the vault contract (default USDC)
 */

const StellarSdk = require("@stellar/stellar-sdk");
const { toApiError } = require("../utils/sorobanErrors");
const { decryptAesCbc } = require("../utils/symmetricEncryption");

const { networkPassphrase, getRpc, waitForSorobanTx } = require("../config/soroban");

const ONCHAIN_ASSET = process.env.SAVINGS_ONCHAIN_ASSET || "USDC";
const STROOPS_PER_UNIT = 10000000n;
const TX_TIMEOUT_SECS = 30;

function getContractId() {
  const contractId = process.env.SAVINGS_VAULT_CONTRACT_ID;
  if (!contractId) {
    throw Object.assign(new Error("SAVINGS_VAULT_CONTRACT_ID is not configured"), { status: 500 });
  }
  return contractId;
}

/** DB amounts are decimal(20,7); the contract takes i128 stroops (7 decimal places). */
function toStroops(amount) {
  const [whole, frac] = Number(amount).toFixed(7).split(".");
  return BigInt(whole) * STROOPS_PER_UNIT + BigInt(frac);
}

function fromStroops(stroops) {
  const value = BigInt(stroops);
  const whole = value / STROOPS_PER_UNIT;
  const frac = (value % STROOPS_PER_UNIT).toString().padStart(7, "0");
  return `${whole}.${frac}`;
}

function loadUserKeypair(encryptedSecretKey) {
  return StellarSdk.Keypair.fromSecret(decryptAesCbc(encryptedSecretKey));
}

function addressArg(address) {
  return StellarSdk.nativeToScVal(address, { type: "address" });
}

async function buildCall(sourcePublicKey, method, args) {
  const account = await getRpc().getAccount(sourcePublicKey);
  const contract = new StellarSdk.Contract(getContractId());
  return new StellarSdk.TransactionBuilder(account, {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(TX_TIMEOUT_SECS)
    .build();
}

async function simulateCall(sourcePublicKey, method, args) {
  const rpc = getRpc();
  const tx = await buildCall(sourcePublicKey, method, args);
  const sim = await rpc.simulateTransaction(tx);
  if (StellarSdk.SorobanRpc.Api.isSimulationError(sim)) {
    throw toApiError(sim, "savingsVault");
  }
  return sim;
}

async function submitCall(keypair, method, args) {
  const rpc = getRpc();
  const tx = await buildCall(keypair.publicKey(), method, args);

  let prepared;
  try {
    prepared = await rpc.prepareTransaction(tx);
  } catch (err) {
    throw toApiError(err, "savingsVault");
  }
  prepared.sign(keypair);

  const result = await rpc.sendTransaction(prepared);
  if (result.status === "ERROR") {
    throw toApiError(result, "savingsVault");
  }

  const response = await waitForSorobanTx(rpc, result);
  if (response.status !== "SUCCESS") {
    throw toApiError(response, "savingsVault");
  }

  return { response, txHash: result.hash };
}

/** Read-only contract call; returns the native value of the return value (or null). */
async function readCall(publicKey, method, args) {
  const sim = await simulateCall(publicKey, method, args);
  return sim.result?.retval ? StellarSdk.scValToNative(sim.result.retval) : null;
}

/**
 * Extract the `Withdrawal` event payload ({ user, vault_id, amount, penalty }) from
 * simulation diagnostic events. The contract's penalty is read from here rather
 * than recomputed in the DB.
 */
function findWithdrawalEvent(events = []) {
  for (const entry of events) {
    const diag = typeof entry === "string"
      ? StellarSdk.xdr.DiagnosticEvent.fromXDR(entry, "base64")
      : entry;
    const body = diag.event().body().v0();
    const topics = body.topics();
    if (topics.length > 0 && StellarSdk.scValToNative(topics[0]) === "Withdrawal") {
      return StellarSdk.scValToNative(body.data());
    }
  }
  return null;
}

function penaltyFromSimulation(sim) {
  const evt = findWithdrawalEvent(sim.events);
  if (!evt) {
    throw Object.assign(new Error("Withdrawal event missing from contract simulation"), {
      status: 502,
      code: "CONTRACT_ERROR",
    });
  }
  return BigInt(evt.penalty);
}

function withdrawArgs(user, vaultId, amountStroops) {
  return [
    addressArg(user),
    StellarSdk.nativeToScVal(vaultId, { type: "u32" }),
    StellarSdk.nativeToScVal(amountStroops, { type: "i128" }),
  ];
}

function toVaultView(vaultId, vault) {
  return {
    vaultId: Number(vaultId),
    balance: fromStroops(vault.balance),
    unlockTime: Number(vault.unlock_time),
    lastAccrueTime: Number(vault.last_accrue_time),
    accruedInterest: fromStroops(vault.accrued_interest),
  };
}

/**
 * Deposit into a new vault. Returns the contract-assigned vault id and tx hash.
 * @param {StellarSdk.Keypair} userKeypair
 * @param {string|number} amount - human units (7 decimal places)
 * @param {number} unlockTime - unix seconds
 */
async function deposit(userKeypair, amount, unlockTime) {
  const args = [
    addressArg(userKeypair.publicKey()),
    StellarSdk.nativeToScVal(toStroops(amount), { type: "i128" }),
    StellarSdk.nativeToScVal(BigInt(unlockTime), { type: "u64" }),
  ];

  const { response, txHash } = await submitCall(userKeypair, "deposit", args);
  return { vaultId: Number(StellarSdk.scValToNative(response.returnValue)), txHash };
}

/**
 * Pre-flight penalty for an early withdrawal, taken from contract simulation.
 * @returns {Promise<{ penalty: string, payout: string, penalty_bps: number }>}
 */
async function quoteWithdraw(publicKey, vaultId, amount) {
  const amountStroops = toStroops(amount);
  const sim = await simulateCall(publicKey, "withdraw", withdrawArgs(publicKey, vaultId, amountStroops));
  const penalty = penaltyFromSimulation(sim);
  return {
    penalty: fromStroops(penalty),
    payout: fromStroops(amountStroops - penalty),
    penalty_bps: Number((penalty * 10000n) / amountStroops),
  };
}

/**
 * Withdraw from a vault. The penalty is the one the contract simulation reports
 * for this call; the submitted transaction applies the same contract formula.
 * @returns {Promise<{ txHash: string, penalty: string, payout: string, penalty_bps: number }>}
 */
async function withdraw(userKeypair, vaultId, amount) {
  const publicKey = userKeypair.publicKey();
  const amountStroops = toStroops(amount);
  const args = withdrawArgs(publicKey, vaultId, amountStroops);

  const sim = await simulateCall(publicKey, "withdraw", args);
  const penalty = penaltyFromSimulation(sim);

  const { txHash } = await submitCall(userKeypair, "withdraw", args);
  return {
    txHash,
    penalty: fromStroops(penalty),
    payout: fromStroops(amountStroops - penalty),
    penalty_bps: Number((penalty * 10000n) / amountStroops),
  };
}

/** Paginated open vaults for a user's public key, as `{ vaultId, balance, ... }`. */
async function getVaults(user, start = 0, limit = 50) {
  const pairs = await readCall(user, "get_vaults", [
    addressArg(user),
    StellarSdk.nativeToScVal(start, { type: "u32" }),
    StellarSdk.nativeToScVal(limit, { type: "u32" }),
  ]);
  return (pairs || []).map(([vaultId, vault]) => toVaultView(vaultId, vault));
}

/** One open vault, or null when the contract has no such vault. */
async function getVault(user, vaultId) {
  const vault = await readCall(user, "get_vault", [
    addressArg(user),
    StellarSdk.nativeToScVal(vaultId, { type: "u32" }),
  ]);
  return vault ? toVaultView(vaultId, vault) : null;
}

/** Yield accrued by a user, in human units. */
async function getYieldAccrued(user) {
  const amount = await readCall(user, "get_yield_accrued", [addressArg(user)]);
  return fromStroops(BigInt(amount ?? 0));
}

module.exports = {
  ONCHAIN_ASSET,
  loadUserKeypair,
  deposit,
  withdraw,
  quoteWithdraw,
  getVaults,
  getVault,
  getYieldAccrued,
  toStroops,
  fromStroops,
};
