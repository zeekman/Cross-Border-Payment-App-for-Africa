/**
 * Single source of Soroban RPC configuration (#1301) and the shared
 * transaction-confirmation poller (#1300).
 *
 * SOROBAN_RPC_URL is required on mainnet (SDF runs no public mainnet RPC) and
 * is validated at startup by utils/validateEnv.js.
 */
const fs = require('fs');
const path = require('path');
const StellarSdk = require('@stellar/stellar-sdk');

const isTestnet = process.env.STELLAR_NETWORK !== 'mainnet';
const networkPassphrase = isTestnet
  ? StellarSdk.Networks.TESTNET
  : StellarSdk.Networks.PUBLIC;
const rpcUrl = process.env.SOROBAN_RPC_URL || (isTestnet ? 'https://soroban-testnet.stellar.org' : undefined);

const DEFAULT_TIMEOUT_MS = parseInt(process.env.SOROBAN_CONFIRMATION_TIMEOUT_MS || '60000', 10);

function getRpc() {
  if (!rpcUrl) throw new Error('SOROBAN_RPC_URL is not configured');
  return new StellarSdk.SorobanRpc.Server(rpcUrl);
}

class TxTimeoutError extends Error {
  constructor(hash, timeoutMs) {
    super(`Soroban transaction ${hash} not confirmed within ${timeoutMs}ms`);
    this.name = 'TxTimeoutError';
    this.code = 'TX_TIMEOUT';
    this.status = 504;
    this.hash = hash;
  }
}

/**
 * Poll getTransaction until the submitted tx leaves PENDING/NOT_FOUND, with
 * backoff, giving up after timeoutMs.
 *
 * @param {object} rpc         - SorobanRpc.Server
 * @param {object} sendResult  - result of rpc.sendTransaction()
 * @returns {Promise<object>}  final getTransaction response
 */
async function waitForSorobanTx(rpc, sendResult, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (sendResult.status === 'TRY_AGAIN_LATER') {
    throw Object.assign(new Error('Soroban RPC busy, try again later'), { status: 503, code: 'TRY_AGAIN_LATER' });
  }

  const { hash } = sendResult;
  const deadline = Date.now() + timeoutMs;
  let delay = 1000;
  // DUPLICATE means the tx was already submitted — poll it like PENDING.
  let response = { status: 'PENDING' };
  while (response.status === 'PENDING' || response.status === 'NOT_FOUND') {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new TxTimeoutError(hash, timeoutMs);
    const wait = Math.min(delay, remaining);
    await new Promise((resolve) => { setTimeout(resolve, wait); });
    delay = Math.min(delay * 1.5, 5000);
    response = await rpc.getTransaction(hash);
  }
  return response;
}

/**
 * Map of deployment-manifest contract keys to the backend env var names read
 * by the rest of the app. Keys are normalised (lowercase, non-alphanumerics
 * collapsed to `_`) so both `kyc-attestation` and `kyc_attestation` match.
 */
const CONTRACT_ENV_VARS = {
  kyc_attestation: 'KYC_ATTESTATION_CONTRACT_ID',
  dispute_resolution: 'DISPUTE_RESOLUTION_CONTRACT_ID',
  escrow: 'ESCROW_CONTRACT_ID',
  fee_distributor: 'FEE_DISTRIBUTOR_CONTRACT_ID',
  recurring_payments: 'RECURRING_PAYMENTS_CONTRACT_ID',
  savings_vault: 'SAVINGS_VAULT_CONTRACT_ID',
  loyalty_token: 'LOYALTY_TOKEN_CONTRACT_ID',
  invoice_financing: 'INVOICE_FINANCING_CONTRACT_ID',
  payment_splitter: 'PAYMENT_SPLITTER_CONTRACT_ID',
};

function normalizeContractKey(key) {
  return String(key).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

/**
 * Resolve the path to `contracts/deployments/<network>.json`.
 * Overridable via DEPLOYMENTS_DIR for non-standard layouts.
 */
function getDeploymentManifestPath(network = isTestnet ? 'testnet' : 'mainnet') {
  const dir = process.env.DEPLOYMENTS_DIR
    || path.resolve(__dirname, '..', '..', '..', 'contracts', 'deployments');
  return path.join(dir, `${network}.json`);
}

/**
 * Load the deployment manifest written by `contracts/deploy.sh`.
 * Returns null when the manifest does not exist (e.g. local dev without a
 * deployment), so callers can fall back to env vars.
 *
 * @param {string} [network] - 'testnet' | 'mainnet'
 * @returns {object|null} parsed manifest
 */
function loadDeploymentManifest(network = isTestnet ? 'testnet' : 'mainnet') {
  const manifestPath = getDeploymentManifestPath(network);
  if (!fs.existsSync(manifestPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    throw new Error(`Failed to parse deployment manifest ${manifestPath}: ${err.message}`);
  }
}

/**
 * Extract a flat `{ contractKey: contractId }` map from a manifest. Supports
 * both `{ contracts: { escrow: { id } } }` and `{ contracts: { escrow: "C..." } }`.
 */
function extractContractIds(manifest) {
  const contracts = (manifest && (manifest.contracts || manifest)) || {};
  const ids = {};
  for (const [key, value] of Object.entries(contracts)) {
    const id = typeof value === 'string' ? value : value && (value.id || value.contractId || value.address);
    if (id) ids[normalizeContractKey(key)] = id;
  }
  return ids;
}

/**
 * Build `KEY=VALUE` env entries for the deployed contract ids.
 *
 * @param {object} [manifest] - manifest object; loaded from disk when omitted
 * @returns {Record<string,string>} env var name -> contract id
 */
function getContractEnvFromManifest(manifest = loadDeploymentManifest()) {
  if (!manifest) return {};
  const ids = extractContractIds(manifest);
  const env = {};
  for (const [key, id] of Object.entries(ids)) {
    const envVar = CONTRACT_ENV_VARS[key];
    if (envVar) env[envVar] = id;
  }
  return env;
}

/**
 * Render the manifest's contract ids as `.env` lines, suitable for appending
 * to a backend `.env` file or printing to stdout.
 *
 * @param {object} [manifest]
 * @returns {string}
 */
function generateContractEnvFile(manifest = loadDeploymentManifest()) {
  const env = getContractEnvFromManifest(manifest);
  return Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n');
}

/**
 * Apply deployed contract ids from the manifest onto `process.env` without
 * clobbering values that are already explicitly set.
 *
 * @param {object} [manifest]
 * @returns {Record<string,string>} the env entries that were applied
 */
function applyContractEnvFromManifest(manifest = loadDeploymentManifest()) {
  const env = getContractEnvFromManifest(manifest);
  const applied = {};
  for (const [key, value] of Object.entries(env)) {
    if (!process.env[key]) {
      process.env[key] = value;
      applied[key] = value;
    }
  }
  return applied;
}

module.exports = {
  isTestnet,
  networkPassphrase,
  rpcUrl,
  getRpc,
  TxTimeoutError,
  waitForSorobanTx,
  CONTRACT_ENV_VARS,
  getDeploymentManifestPath,
  loadDeploymentManifest,
  extractContractIds,
  getContractEnvFromManifest,
  generateContractEnvFile,
  applyContractEnvFromManifest,
};
