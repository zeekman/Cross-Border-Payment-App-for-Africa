#!/bin/bash

# Soroban Contract Deployment Script
# Deploys, initialises and wires the full AfriPay contract suite in one
# idempotent, dependency-ordered run.
#
# Usage:
#   STELLAR_NETWORK=testnet SOROBAN_IDENTITY=<identity> ./deploy.sh
#   STELLAR_NETWORK=testnet SOROBAN_IDENTITY=<identity> ./deploy.sh --dry-run
#   STELLAR_NETWORK=mainnet SOROBAN_IDENTITY=<identity> ./deploy.sh --confirm-mainnet
#
# Optional:
#   CONTRACT=<name>   Deploy only a single contract (dependency wiring for that
#                     contract is still performed when its dependencies are
#                     already recorded in deployments/<network>.json).
#
# Deployment order (dependency-ordered):
#   1. kyc-attestation
#   2. dispute-resolution
#   3. fee-distributor
#   4. escrow                (needs kyc-attestation, dispute-resolution)
#   5. recurring-payments    (needs fee-distributor)
#   6. savings-vault         (needs fee-distributor)
#   7. agent-escrow
#   8. multisig-approval
#   9. loyalty-token         (needs kyc-attestation)
#
# Outputs:
#   contracts/deployments/<network>.json   machine-readable manifest
#   contracts/.env                         backend-consumable env vars

set -euo pipefail

: "${SOROBAN_IDENTITY:=}" "${SOROBAN_SECRET_KEY:=}" "${EXPECTED_WASM_HASH:=}"
: "${SOROBAN_RPC_HOST:=}" "${SOROBAN_NETWORK_PASSPHRASE:=}"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Parse arguments
NETWORK="${STELLAR_NETWORK:-testnet}"
CONFIRM_MAINNET=false
DRY_RUN=false
TARGET_CONTRACT="${CONTRACT:-}"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --network)
            NETWORK="$2"
            shift 2
            ;;
        --confirm-mainnet)
            CONFIRM_MAINNET=true
            shift
            ;;
        --dry-run)
            DRY_RUN=true
            shift
            ;;
        --contract)
            TARGET_CONTRACT="$2"
            shift 2
            ;;
        *)
            echo -e "${RED}Unknown argument: $1${NC}"
            exit 1
            ;;
    esac
done

if [[ "$NETWORK" != "testnet" && "$NETWORK" != "mainnet" ]]; then
    echo -e "${RED}Error: --network must be 'testnet' or 'mainnet'${NC}"
    exit 1
fi

if [[ "$NETWORK" == "mainnet" && "$CONFIRM_MAINNET" != "true" && "$DRY_RUN" != "true" ]]; then
    echo -e "${RED}Error: Mainnet deployment requires --confirm-mainnet flag to prevent accidental production deployments.${NC}"
    exit 1
fi

# Explicit, unambiguous mainnet confirmation: the network name is echoed back and
# the operator must type it literally. A bare yes/no answer is not enough, because
# contract deployments/upgrades are IRREVERSIBLE on-chain.
confirm_mainnet_deployment() {
    [[ "$NETWORK" != "mainnet" ]] && return 0
    [[ "$DRY_RUN" == "true" ]] && return 0

    cat << CONFIRM_EOF

${RED}══════════════════════════════════════════════════════════════════${NC}
${RED}⚠  DANGER ZONE — MAINNET  ${NC}
${RED}══════════════════════════════════════════════════════════════════${NC}
${YELLOW}You are about to DEPLOY + INITIALIZE on:${NC} ${RED}MAINNET${NC}
${YELLOW}  Network name : ${NETWORK}${NC}
${YELLOW}  Network passphrase : auto-derived from $NETWORK${NC}
${YELLOW}  Contracts    : ${TARGET_CONTRACT:-all nine contracts}${NC}

${RED}Contract deployments/upgrades are IRREVERSIBLE on-chain. Once a new${NC}
${RED}WASM hash is applied, the previous bytecode cannot be restored.${NC}

${YELLOW}To proceed, type exactly:${NC} ${GREEN}CONFIRM_MAINNET${NC}
${YELLOW}Any other input will abort without touching the network.${NC}
CONFIRM_EOF

    read -r -p "> " confirmation
    if [[ "$confirmation" != "CONFIRM_MAINNET" ]]; then
        echo -e "${RED}✗ Confirmation \"${confirmation:-<empty>}\" did not match CONFIRM_MAINNET. Aborting — no changes were made to ${NETWORK}.${NC}"
        exit 1
    fi
    echo -e "${GREEN}✓ Confirmed. Proceeding with deployment on ${NETWORK}.${NC}"
}

confirm_mainnet_deployment

CONTRACT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG_FILE="${CONTRACT_DIR}/config/${NETWORK}.json"
DEPLOYMENTS_DIR="${CONTRACT_DIR}/deployments"
DEPLOYMENTS_FILE="${DEPLOYMENTS_DIR}/${NETWORK}.json"
DEPLOYED_IDS_FILE="${CONTRACT_DIR}/.env"

# ---------------------------------------------------------------------------
# Contract registry (dependency order)
# ---------------------------------------------------------------------------
ALL_CONTRACTS=(
    kyc-attestation
    dispute-resolution
    fee-distributor
    escrow
    recurring-payments
    savings-vault
    agent-escrow
    multisig-approval
    loyalty-token
)

contract_name() {
    case "$1" in
        escrow)             echo "escrow_contract" ;;
        recurring-payments) echo "recurring_payments_contract" ;;
        savings-vault)      echo "savings_vault_contract" ;;
        fee-distributor)    echo "fee_distributor_contract" ;;
        dispute-resolution) echo "dispute_resolution_contract" ;;
        kyc-attestation)    echo "kyc_attestation_contract" ;;
        agent-escrow)       echo "agent_escrow_contract" ;;
        multisig-approval)  echo "multisig_approval" ;;
        loyalty-token)      echo "loyalty_token_contract" ;;
        *) return 1 ;;
    esac
}

contract_env_var() {
    echo "$(echo "$1" | tr '[:lower:]-' '[:upper:]_')_CONTRACT_ID"
}

is_valid_contract() {
    local c
    for c in "${ALL_CONTRACTS[@]}"; do
        [[ "$c" == "$1" ]] && return 0
    done
    return 1
}

if [[ -n "$TARGET_CONTRACT" ]] && ! is_valid_contract "$TARGET_CONTRACT"; then
    echo -e "${RED}Unknown contract: $TARGET_CONTRACT. Valid options: ${ALL_CONTRACTS[*]}${NC}"
    exit 1
fi

# ---------------------------------------------------------------------------
# JSON helpers (jq is required)
# ---------------------------------------------------------------------------
if ! command -v jq &> /dev/null; then
    echo -e "${RED}Error: jq is required to read config and write deployment manifests.${NC}"
    echo "Install from: https://jqlang.github.io/jq/download/"
    exit 1
fi

if [[ ! -f "$CONFIG_FILE" ]]; then
    echo -e "${RED}Error: network config not found: $CONFIG_FILE${NC}"
    exit 1
fi

# cfg <jq-path> [default] — read a value from the network config file.
cfg() {
    local path="$1" default="${2:-}"
    local value
    value=$(jq -r "$path // empty" "$CONFIG_FILE" 2>/dev/null || true)
    if [[ -z "$value" || "$value" == "null" ]]; then
        echo "$default"
    else
        echo "$value"
    fi
}

# ---------------------------------------------------------------------------
# Deployment manifest helpers
# ---------------------------------------------------------------------------
mkdir -p "$DEPLOYMENTS_DIR"

if [[ ! -f "$DEPLOYMENTS_FILE" ]]; then
    echo '{}' > "$DEPLOYMENTS_FILE"
fi

# manifest_get <contract> <field>
manifest_get() {
    jq -r --arg c "$1" --arg f "$2" '.[$c][$f] // empty' "$DEPLOYMENTS_FILE" 2>/dev/null || true
}

# manifest_set <contract> <contract_id> <wasm_hash>
manifest_set() {
    local contract="$1" contract_id="$2" wasm_hash="$3" tmp
    tmp=$(mktemp)
    jq --arg c "$contract" \
       --arg id "$contract_id" \
       --arg hash "$wasm_hash" \
       --arg network "$NETWORK" \
       --arg rpc "$SOROBAN_RPC_HOST" \
       --arg passphrase "$SOROBAN_NETWORK_PASSPHRASE" \
       --arg git_sha "$GIT_SHA" \
       --arg deployed_at "$(date -u +'%Y-%m-%dT%H:%M:%SZ')" \
       '.[$c] = {
          contract_id: $id,
          wasm_hash: $hash,
          network: $network,
          rpc_host: $rpc,
          network_passphrase: $passphrase,
          git_sha: $git_sha,
          deployed_at: $deployed_at
        }' "$DEPLOYMENTS_FILE" > "$tmp"
    mv "$tmp" "$DEPLOYMENTS_FILE"
}

# resolve_contract_id <contract> — from manifest, then env, then .env file.
resolve_contract_id() {
    local contract="$1" id env_var
    id=$(manifest_get "$contract" "contract_id")
    if [[ -n "$id" ]]; then
        echo "$id"
        return 0
    fi
    env_var=$(contract_env_var "$contract")
    if [[ -n "${!env_var:-}" ]]; then
        echo "${!env_var}"
        return 0
    fi
    if [[ -f "$DEPLOYED_IDS_FILE" ]]; then
        id=$(grep -E "^${env_var}=" "$DEPLOYED_IDS_FILE" | tail -1 | cut -d'=' -f2- | tr -d '[:space:]' || true)
        if [[ -n "$id" ]]; then
            echo "$id"
            return 0
        fi
    fi
    return 1
}

# ---------------------------------------------------------------------------
# Prerequisites
# ---------------------------------------------------------------------------
echo -e "${YELLOW}=== Soroban AfriPay Contract Suite Deployment ===${NC}"
echo -e "${YELLOW}>>> DEPLOYING TO NETWORK: ${NETWORK} <<<${NC}"
echo "Contract Directory: $CONTRACT_DIR"
echo "Config File: $CONFIG_FILE"
[[ "$DRY_RUN" == "true" ]] && echo -e "${YELLOW}>>> DRY RUN — no on-chain actions will be performed <<<${NC}"

echo -e "\n${YELLOW}Step 1: Checking prerequisites...${NC}"

if command -v stellar &> /dev/null; then
    SOROBAN_CLI="stellar"
elif command -v soroban &> /dev/null; then
    SOROBAN_CLI="soroban"
else
    echo -e "${RED}Error: Stellar CLI is not installed.${NC}"
    echo "Install from: https://developers.stellar.org/docs/tools/developer-tools/cli/install-cli"
    exit 1
fi
echo "Using CLI: $SOROBAN_CLI"

if ! command -v cargo &> /dev/null; then
    echo -e "${RED}Error: cargo is not installed.${NC}"
    echo "Install from: https://rustup.rs/"
    exit 1
fi

if ! command -v sha256sum &> /dev/null; then
    echo -e "${RED}Error: sha256sum is not installed.${NC}"
    exit 1
fi

GIT_SHA=$(git -C "$CONTRACT_DIR" rev-parse HEAD 2>/dev/null || echo "unknown")
echo "Git SHA: $GIT_SHA"

echo -e "${GREEN}✓ Prerequisites OK${NC}"

# ---------------------------------------------------------------------------
# Network settings
# ---------------------------------------------------------------------------
if [ -z "$SOROBAN_RPC_HOST" ]; then
    if [ "$NETWORK" = "mainnet" ]; then
        export SOROBAN_RPC_HOST="https://mainnet.soroban.stellar.org"
    else
        export SOROBAN_RPC_HOST="https://soroban-testnet.stellar.org"
    fi
fi

if [ -z "$SOROBAN_NETWORK_PASSPHRASE" ]; then
    if [ "$NETWORK" = "mainnet" ]; then
        export SOROBAN_NETWORK_PASSPHRASE="Public Global Stellar Network ; September 2015"
    else
        export SOROBAN_NETWORK_PASSPHRASE="Test SDF Network ; September 2015"
    fi
fi

echo "RPC Host: $SOROBAN_RPC_HOST"
echo "Network Passphrase: $SOROBAN_NETWORK_PASSPHRASE"

# Resolve the signing identity. The secret key is never passed on the command
# line (visible via ps / shell history); a named CLI identity is used instead.
# See README "Deployer identity setup".
if [[ "$DRY_RUN" != "true" ]]; then
    if [ -z "$SOROBAN_IDENTITY" ]; then
        if [ "$NETWORK" = "mainnet" ]; then
            echo -e "${RED}Error: mainnet deploys require SOROBAN_IDENTITY (a named CLI identity, e.g. a Ledger key).${NC}"
            exit 1
        fi
        if [ -z "$SOROBAN_SECRET_KEY" ]; then
            echo -e "${YELLOW}Note: set SOROBAN_IDENTITY (or SOROBAN_SECRET_KEY on testnet) to deploy.${NC}"
            exit 1
        fi
        SOROBAN_IDENTITY="afripay-testnet-deployer"
        # Import the key via stdin so it never appears in argv
        printf '%s\n' "$SOROBAN_SECRET_KEY" | $SOROBAN_CLI keys add "$SOROBAN_IDENTITY" --secret-key --overwrite >/dev/null
    fi
    unset SOROBAN_SECRET_KEY
fi

# ---------------------------------------------------------------------------
# Step 2: Build all WASM files once
# ---------------------------------------------------------------------------
echo -e "\n${YELLOW}Step 2: Building all contracts (WASM)...${NC}"

declare -A WASM_FILES
declare -A WASM_HASHES

for contract in "${ALL_CONTRACTS[@]}"; do
    name=$(contract_name "$contract")
    subdir="$CONTRACT_DIR/$contract"

    if [ ! -f "$subdir/Cargo.toml" ]; then
        echo -e "${RED}Error: Cargo.toml not found for $contract in $subdir${NC}"
        exit 1
    fi

    echo -e "${YELLOW}  Building $contract...${NC}"
    if ! (cd "$subdir" && cargo build --release --target wasm32-unknown-unknown); then
        echo -e "${RED}✗ Build failed for contract: $contract${NC}"
        exit 1
    fi

    wasm_file="$subdir/target/wasm32-unknown-unknown/release/${name}.wasm"
    if [ ! -f "$wasm_file" ]; then
        echo -e "${RED}✗ WASM file not built for $contract: $wasm_file${NC}"
        exit 1
    fi

    # Optimize the WASM for Soroban when supported
    if $SOROBAN_CLI contract optimize --help > /dev/null 2>&1; then
        if ! $SOROBAN_CLI contract optimize --wasm "$wasm_file" --output-wasm "$wasm_file"; then
            echo -e "${RED}✗ WASM optimization failed for contract: $contract${NC}"
            exit 1
        fi
    fi

    wasm_hash=$(sha256sum "$wasm_file" | awk '{print $1}')
    WASM_FILES["$contract"]="$wasm_file"
    WASM_HASHES["$contract"]="$wasm_hash"
    echo -e "${GREEN}  ✓ $contract built (hash: $wasm_hash)${NC}"
done

echo -e "${GREEN}✓ All contracts built${NC}"

# ---------------------------------------------------------------------------
# Step 3: Pre-network quality gate
# ---------------------------------------------------------------------------
echo -e "\n${YELLOW}Step 3: Running pre-network quality gate (cargo build + cargo test)...${NC}"

for contract in "${ALL_CONTRACTS[@]}"; do
    subdir="$CONTRACT_DIR/$contract"
    echo -e "${YELLOW}  Testing $contract...${NC}"
    if ! (cd "$subdir" && cargo build --release && cargo test); then
        echo -e "${RED}✗ Quality gate failed for contract: $contract${NC}"
        exit 1
    fi
done

echo -e "${GREEN}✓ Quality gate passed: cargo build and cargo test succeeded. Safe to proceed to network.${NC}"

# ---------------------------------------------------------------------------
# Step 4: Deploy in dependency order
# ---------------------------------------------------------------------------
echo -e "\n${YELLOW}Step 4: Deploying contracts in dependency order...${NC}"

# Contracts to process in this run
if [[ -n "$TARGET_CONTRACT" ]]; then
    PROCESS_CONTRACTS=("$TARGET_CONTRACT")
else
    PROCESS_CONTRACTS=("${ALL_CONTRACTS[@]}")
fi

# deploy_contract <contract> — deploys if not already deployed with same hash.
# Sets DEPLOYED_ID for the contract.
deploy_contract() {
    local contract="$1"
    local wasm_file="${WASM_FILES[$contract]}"
    local wasm_hash="${WASM_HASHES[$contract]}"
    local existing_id existing_hash

    existing_id=$(manifest_get "$contract" "contract_id")
    existing_hash=$(manifest_get "$contract" "wasm_hash")

    if [[ -n "$existing_id" && "$existing_hash" == "$wasm_hash" ]]; then
        echo -e "${GREEN}  ✓ $contract already deployed with matching WASM hash ($existing_id) — skipping${NC}"
        DEPLOYED_ID="$existing_id"
        return 0
    fi

    if [[ "$DRY_RUN" == "true" ]]; then
        echo -e "${YELLOW}  [dry-run] would deploy $contract (hash: $wasm_hash)${NC}"
        DEPLOYED_ID="${existing_id:-DRYRUN_${contract}}"
        return 0
    fi

    echo -e "${YELLOW}  Deploying $contract...${NC}"
    local deploy_out
    if ! deploy_out=$($SOROBAN_CLI contract deploy \
        --wasm "$wasm_file" \
        --source "$SOROBAN_IDENTITY" \
        --network "$NETWORK"); then
        echo -e "${RED}✗ Deployment failed for contract: $contract${NC}"
        exit 1
    fi

    local contract_id
    contract_id=$(printf '%s\n' "$deploy_out" | tail -1 | tr -d '[:space:]')

    if ! [[ "$contract_id" =~ ^C[A-Z2-7]{55}$ ]]; then
        echo -e "${RED}✗ Deploy returned an invalid contract ID for $contract: '$contract_id'${NC}"
        exit 1
    fi

    manifest_set "$contract" "$contract_id" "$wasm_hash"
    DEPLOYED_ID="$contract_id"
    echo -e "${GREEN}  ✓ $contract deployed: $contract_id${NC}"
}

# initialize_contract <contract> <contract_id>
initialize_contract() {
    local contract="$1" contract_id="$2"
    local admin_address init_args=()

    admin_address=$(cfg '.admin_address')
    if [[ -z "$admin_address" ]]; then
        echo -e "${RED}✗ Missing admin_address in $CONFIG_FILE (needed to initialize $contract)${NC}"
        exit 1
    fi

    case "$contract" in
        escrow)
            local usdc_address
            usdc_address=$(cfg '.usdc_address')
            [[ -n "$usdc_address" ]] || { echo -e "${RED}✗ Missing usdc_address in $CONFIG_FILE for $contract${NC}"; exit 1; }
            init_args=(--admin "$admin_address" --usdc_address "$usdc_address")
            ;;
        fee-distributor)
            local split_bps
            split_bps=$(cfg '.fee_distributor.split_bps' '10000')
            init_args=(--admin "$admin_address" --split_bps "$split_bps")
            ;;
        savings-vault)
            local usdc_address penalty_bps
            usdc_address=$(cfg '.usdc_address')
            [[ -n "$usdc_address" ]] || { echo -e "${RED}✗ Missing usdc_address in $CONFIG_FILE for $contract${NC}"; exit 1; }
            penalty_bps=$(cfg '.savings_vault.penalty_bps' '1000')
            init_args=(--admin "$admin_address" --token_address "$usdc_address" --penalty_bps "$penalty_bps")
            ;;
        recurring-payments)
            local usdc_address fee_bps
            usdc_address=$(cfg '.usdc_address')
            [[ -n "$usdc_address" ]] || { echo -e "${RED}✗ Missing usdc_address in $CONFIG_FILE for $contract${NC}"; exit 1; }
            fee_bps=$(cfg '.recurring_payments.fee_bps' '0')
            init_args=(--admin "$admin_address" --token_address "$usdc_address" --fee_bps "$fee_bps")
            ;;
        kyc-attestation)
            init_args=(--admin "$admin_address")
            ;;
        agent-escrow)
            local usdc_address cancel_window
            usdc_address=$(cfg '.usdc_address')
            [[ -n "$usdc_address" ]] || { echo -e "${RED}✗ Missing usdc_address in $CONFIG_FILE for $contract${NC}"; exit 1; }
            cancel_window=$(cfg '.agent_escrow.cancel_window_seconds' '86400')
            init_args=(--admin "$admin_address" --usdc_address "$usdc_address" --cancel_window_seconds "$cancel_window")
            ;;
        dispute-resolution)
            local arbitrator usdc_address super_arbitrator max_evidence
            arbitrator=$(cfg '.dispute_resolution.arbitrator')
            usdc_address=$(cfg '.usdc_address')
            super_arbitrator=$(cfg '.dispute_resolution.super_arbitrator')
            max_evidence=$(cfg '.dispute_resolution.max_evidence_bytes' '65536')
            [[ -n "$arbitrator" ]] || { echo -e "${RED}✗ Missing dispute_resolution.arbitrator in $CONFIG_FILE for $contract${NC}"; exit 1; }
            [[ -n "$usdc_address" ]] || { echo -e "${RED}✗ Missing usdc_address in $CONFIG_FILE for $contract${NC}"; exit 1; }
            [[ -n "$super_arbitrator" ]] || { echo -e "${RED}✗ Missing dispute_resolution.super_arbitrator in $CONFIG_FILE for $contract${NC}"; exit 1; }
            init_args=(--admin "$admin_address" --arbitrator "$arbitrator" --usdc_address "$usdc_address" --max_evidence_bytes "$max_evidence" --super_arbitrator "$super_arbitrator")
            ;;
        multisig-approval)
            local approvers quorum
            approvers=$(cfg '.multisig_approval.approvers')
            quorum=$(cfg '.multisig_approval.quorum')
            [[ -n "$approvers" ]] || { echo -e "${RED}✗ Missing multisig_approval.approvers in $CONFIG_FILE for $contract${NC}"; exit 1; }
            [[ -n "$quorum" ]] || { echo -e "${RED}✗ Missing multisig_approval.quorum in $CONFIG_FILE for $contract${NC}"; exit 1; }
            init_args=(--admin "$admin_address" --approvers "$approvers" --quorum "$quorum")
            ;;
        loyalty-token)
            local max_supply
            max_supply=$(cfg '.loyalty_token.max_supply')
            [[ -n "$max_supply" ]] || { echo -e "${RED}✗ Missing loyalty_token.max_supply in $CONFIG_FILE for $contract${NC}"; exit 1; }
            init_args=(--admin "$admin_address" --max_supply "$max_supply")
            ;;
        *)
            echo -e "${RED}✗ No initialize() definition for contract: $contract${NC}"
            exit 1
            ;;
    esac

    if [[ "$DRY_RUN" == "true" ]]; then
        echo -e "${YELLOW}  [dry-run] would initialize $contract ($contract_id) with: ${init_args[*]}${NC}"
        return 0
    fi

    local admin_identity="${ADMIN_IDENTITY:-$SOROBAN_IDENTITY}"
    local init_sign_args=(--source "$admin_identity")
    if [ -n "${admin_identity:-}" ] && [ "$admin_identity" != "$SOROBAN_IDENTITY" ]; then
        init_sign_args=(--source "$SOROBAN_IDENTITY" --sign-with-key "$admin_identity")
    fi

    echo -e "${YELLOW}  Initializing $contract...${NC}"
    if ! $SOROBAN_CLI contract invoke \
        --id "$contract_id" \
        "${init_sign_args[@]}" \
        --network "$NETWORK" \
        -- initialize "${init_args[@]}"; then
        echo -e "${RED}✗ initialize() failed for contract: $contract ($contract_id)${NC}"
        echo -e "${RED}Do not share this contract ID — it is deployed but uninitialised.${NC}"
        exit 1
    fi

    # Verify the stored admin matches the expected admin.
    local stored_admin
    stored_admin=$($SOROBAN_CLI contract invoke \
        --id "$contract_id" \
        --source "$SOROBAN_IDENTITY" \
        --network "$NETWORK" \
        -- get_admin 2>/dev/null | tail -1 | tr -d '[:space:]"' || true)

    if [ -z "$stored_admin" ]; then
        echo -e "${RED}✗ Could not read back stored admin from $contract ($contract_id).${NC}"
        echo -e "${RED}  Refusing to continue: the contract may have been initialized by a third party.${NC}"
        exit 1
    fi

    if [ "$stored_admin" != "$admin_address" ]; then
        echo -e "${RED}✗ SECURITY: stored admin for $contract does NOT match expected admin!${NC}"
        echo -e "${RED}  Expected: $admin_address${NC}"
        echo -e "${RED}  Stored  : $stored_admin${NC}"
        exit 1
    fi

    echo -e "${GREEN}  ✓ $contract initialized (admin: $stored_admin)${NC}"
}

# wire_contract <contract> <contract_id> <setter> <target_contract>
wire_contract() {
    local contract="$1" contract_id="$2" setter="$3" target_contract="$4"
    local target_id

    if ! target_id=$(resolve_contract_id "$target_contract"); then
        echo -e "${RED}✗ Cannot wire $contract: dependency $target_contract has no recorded contract ID${NC}"
        exit 1
    fi

    if [[ "$DRY_RUN" == "true" ]]; then
        echo -e "${YELLOW}  [dry-run] would call $setter($target_id) on $contract${NC}"
        return 0
    fi

    local admin_identity="${ADMIN_IDENTITY:-$SOROBAN_IDENTITY}"
    local sign_args=(--source "$admin_identity")
    if [ -n "${admin_identity:-}" ] && [ "$admin_identity" != "$SOROBAN_IDENTITY" ]; then
        sign_args=(--source "$SOROBAN_IDENTITY" --sign-with-key "$admin_identity")
    fi

    echo -e "${YELLOW}  Wiring $contract.$setter -> $target_contract ($target_id)...${NC}"
    if ! $SOROBAN_CLI contract invoke \
        --id "$contract_id" \
        "${sign_args[@]}" \
        --network "$NETWORK" \
        -- "$setter" --contract "$target_id"; then
        echo -e "${RED}✗ Wiring failed for contract: $contract ($setter -> $target_contract)${NC}"
        exit 1
    fi
    echo -e "${GREEN}  ✓ $contract.$setter wired to $target_contract${NC}"
}

declare -A DEPLOYED_IDS

for contract in "${PROCESS_CONTRACTS[@]}"; do
    echo -e "\n${YELLOW}--- $contract ---${NC}"

    deploy_contract "$contract"
    contract_id="$DEPLOYED_ID"
    DEPLOYED_IDS["$contract"]="$contract_id"

    # Skip initialize when the contract was already deployed with the same hash
    # and already recorded as initialized in the manifest.
    already_initialized=$(manifest_get "$contract" "initialized")
    if [[ "$already_initialized" == "true" && "$DRY_RUN" != "true" ]]; then
        echo -e "${GREEN}  ✓ $contract already initialized — skipping initialize()${NC}"
    else
        initialize_contract "$contract" "$contract_id"
        if [[ "$DRY_RUN" != "true" ]]; then
            tmp=$(mktemp)
            jq --arg c "$contract" '.[$c].initialized = true' "$DEPLOYMENTS_FILE" > "$tmp"
            mv "$tmp" "$DEPLOYMENTS_FILE"
        fi
    fi

    # Cross-contract wiring
    case "$contract" in
        escrow)
            wire_contract "$contract" "$contract_id" "set_kyc_contract" "kyc-attestation"
            wire_contract "$contract" "$contract_id" "set_dispute_contract" "dispute-resolution"
            ;;
        recurring-payments)
            wire_contract "$contract" "$contract_id" "set_fee_distributor" "fee-distributor"
            ;;
        savings-vault)
            wire_contract "$contract" "$contract_id" "set_fee_distributor" "fee-distributor"
            ;;
        loyalty-token)
            wire_contract "$contract" "$contract_id" "set_kyc_contract" "kyc-attestation"
            ;;
        agent-escrow)
            wire_contract "$contract" "$contract_id" "set_escrow_contract" "escrow"
            ;;
    esac

    # Write contract ID to contracts/.env so the backend can load it as an env var
    if [[ "$DRY_RUN" != "true" ]]; then
        env_var_name=$(contract_env_var "$contract")
        if [ -f "$DEPLOYED_IDS_FILE" ] && grep -q "^${env_var_name}=" "$DEPLOYED_IDS_FILE"; then
            sed -i.bak "s|^${env_var_name}=.*|${env_var_name}=${contract_id}|" "$DEPLOYED_IDS_FILE" && rm -f "${DEPLOYED_IDS_FILE}.bak"
        else
            echo "${env_var_name}=${contract_id}" >> "$DEPLOYED_IDS_FILE"
        fi
    fi
done

# ---------------------------------------------------------------------------
# Step 5: Final manifest summary
# ---------------------------------------------------------------------------
echo -e "\n${YELLOW}Step 5: Deployment summary${NC}"

if [[ "$DRY_RUN" == "true" ]]; then
    echo -e "${YELLOW}Dry run complete — no on-chain actions were performed and no manifest was written.${NC}"
    exit 0
fi

echo -e "${GREEN}✓ Deployment manifest written to $DEPLOYMENTS_FILE${NC}"
echo -e "${GREEN}✓ Contract IDs written to $DEPLOYED_IDS_FILE${NC}"
echo ""
echo "Contract Information:"
for contract in "${ALL_CONTRACTS[@]}"; do
    id=$(manifest_get "$contract" "contract_id")
    if [[ -n "$id" ]]; then
        if [ "$NETWORK" = "mainnet" ]; then
            explorer_url="https://stellar.expert/explorer/public/contract/$id"
        else
            explorer_url="https://stellar.expert/explorer/testnet/contract/$id"
        fi
        echo "  $contract: $id"
        echo "    $explorer_url"
    fi
done
echo ""
echo -e "${YELLOW}Post-Deployment Checklist:${NC}"
echo "  1. Load the deployed contract IDs into your backend:"
echo "       cp contracts/.env backend/.env"
echo "     Or consume the manifest: contracts/deployments/${NETWORK}.json"
echo "  2. initialize() and cross-contract wiring were called automatically"
echo "  3. Restart the backend service to pick up the new contract IDs"
echo ""