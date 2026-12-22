#!/bin/bash
# Generate typed TypeScript clients for every Soroban contract.
#
# 1. Builds all contract WASM artifacts (release, wasm32-unknown-unknown).
# 2. Runs `stellar contract bindings typescript` for each contract and writes
#    the output to backend/src/contracts/generated/<contract>/.
#
# Usage:
#   ./generate-bindings.sh            # regenerate bindings in place
#   ./generate-bindings.sh --check    # regenerate, then fail if the committed
#                                     # bindings differ (used by CI)
#
# Env:
#   SOROBAN_CLI  — CLI binary to use (default: stellar)

set -euo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
BLUE='\033[0;34m'
NC='\033[0m'

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTRACTS_DIR="$(dirname "$SCRIPT_DIR")"
REPO_DIR="$(dirname "$CONTRACTS_DIR")"
OUTPUT_ROOT="$REPO_DIR/backend/src/contracts/generated"
TARGET_DIR="$CONTRACTS_DIR/target/wasm32-unknown-unknown/release"
CLI="${SOROBAN_CLI:-stellar}"
CHECK_MODE=0

# contract directory -> WASM file stem (crate name with '-' replaced by '_')
CONTRACTS=(
  "agent-escrow:agent_escrow_contract"
  "dispute-resolution:dispute_resolution_contract"
  "escrow:escrow_contract"
  "fee-distributor:fee_distributor_contract"
  "kyc-attestation:kyc_attestation_contract"
  "loyalty-token:loyalty_token_contract"
  "multisig-approval:multisig_approval"
  "recurring-payments:recurring_payments_contract"
  "savings-vault:savings_vault_contract"
)

log_info() { echo -e "${BLUE}[INFO]${NC} $1" >&2; }
log_success() { echo -e "${GREEN}[SUCCESS]${NC} $1" >&2; }
log_error() { echo -e "${RED}[ERROR]${NC} $1" >&2; exit 1; }

for arg in "$@"; do
  case "$arg" in
    --check) CHECK_MODE=1 ;;
    *) log_error "Unknown argument: $arg (supported: --check)" ;;
  esac
done

check_prerequisites() {
  command -v cargo >/dev/null 2>&1 || log_error "cargo not found"
  command -v "$CLI" >/dev/null 2>&1 || log_error "$CLI CLI not found (set SOROBAN_CLI)"
}

build_wasm() {
  log_info "Building contract WASM (workspace release build)..."
  (cd "$CONTRACTS_DIR" && cargo build --release --target wasm32-unknown-unknown)
}

generate_one() {
  local dir=$1 stem=$2
  local wasm="$TARGET_DIR/$stem.wasm"
  local out="$OUTPUT_ROOT/$dir"

  [ -f "$wasm" ] || log_error "WASM not found for $dir: $wasm"

  log_info "Generating bindings for $dir -> ${out#$REPO_DIR/}"
  "$CLI" contract bindings typescript \
    --wasm "$wasm" \
    --output-dir "$out" \
    --overwrite
}

check_drift() {
  local rel="${OUTPUT_ROOT#$REPO_DIR/}"
  # Modified or deleted tracked files under the generated tree
  if ! git -C "$REPO_DIR" diff --exit-code -- "$rel" >/dev/null; then
    git -C "$REPO_DIR" --no-pager diff --stat -- "$rel" >&2
    log_error "Committed bindings are out of date. Run contracts/scripts/generate-bindings.sh and commit the result."
  fi
  # Newly generated files that were never committed
  local untracked
  untracked="$(git -C "$REPO_DIR" ls-files --others --exclude-standard -- "$rel")"
  if [ -n "$untracked" ]; then
    echo "$untracked" >&2
    log_error "Generated bindings are not committed. Run contracts/scripts/generate-bindings.sh and commit the result."
  fi
  log_success "Committed bindings match the contract sources."
}

main() {
  check_prerequisites
  build_wasm

  for entry in "${CONTRACTS[@]}"; do
    generate_one "${entry%%:*}" "${entry##*:}"
  done

  log_success "Generated bindings for ${#CONTRACTS[@]} contracts into ${OUTPUT_ROOT#$REPO_DIR/}"

  if [ "$CHECK_MODE" -eq 1 ]; then
    check_drift
  fi
}

main
