#!/bin/bash
# Shared helpers for deploy.sh and scripts/upgrade.sh.
# Source this file; do not execute it directly.
#
#   contract_version <contract-dir>                  -> prints CONTRACT_VERSION
#   check_changelog <changelog> <contract> <version> <wasm-sha256>
#                                                    -> prints the hash and warns
#                                                       on a mismatch (never aborts)

# Prints the CONTRACT_VERSION declared in a contract crate. governance.rs takes
# precedence because that is the value the governance macro reports.
contract_version() {
  local dir=$1 file version
  for file in "$dir/src/governance.rs" "$dir/src/lib.rs"; do
    [ -f "$file" ] || continue
    version=$(grep -m1 -E '^pub const CONTRACT_VERSION: u32' "$file" \
      | sed -E 's/.*= *([0-9]+).*/\1/') || true
    if [ -n "$version" ]; then
      echo "$version"
      return 0
    fi
  done
  return 1
}

# Looks up the WASM SHA-256 recorded under "## <contract> v<version>" in the
# changelog and compares it with the hash just computed. A recorded value of
# TBD, or a missing section, produces a warning, not an error.
check_changelog() {
  local changelog=$1 contract=$2 version=$3 hash=$4 recorded
  echo "WASM SHA-256 for ${contract} v${version}: ${hash}" >&2

  if [ ! -f "$changelog" ]; then
    echo "WARNING: changelog not found: ${changelog}" >&2
    return 0
  fi

  recorded=$(awk -v heading="## ${contract} v${version}" '
    $0 == heading { found = 1; next }
    found && /^## / { exit }
    found && /WASM SHA-256/ {
      sub(/.*`/, ""); sub(/`.*/, ""); print; exit
    }
  ' "$changelog") || true

  if [ -z "$recorded" ]; then
    echo "WARNING: no changelog section '## ${contract} v${version}' in ${changelog}" >&2
    echo "         Add the release entry and record this hash before go-live." >&2
  elif [ "$recorded" = "TBD" ]; then
    echo "WARNING: changelog has no WASM hash recorded for ${contract} v${version} (TBD)." >&2
    echo "         Record ${hash} in ${changelog} before go-live." >&2
  elif [ "$(echo "$recorded" | tr '[:upper:]' '[:lower:]')" != "$(echo "$hash" | tr '[:upper:]' '[:lower:]')" ]; then
    echo "WARNING: WASM hash mismatch for ${contract} v${version}." >&2
    echo "         Changelog: ${recorded}" >&2
    echo "         Built:     ${hash}" >&2
    echo "         Either the build differs from the release or the changelog is stale." >&2
  else
    echo "OK: WASM hash matches changelog entry ${contract} v${version}." >&2
  fi
  return 0
}
