#!/usr/bin/env bash
# Admin actions on the Zylo OperatorRegistry, signed by the deployer keystore created with
# scripts/create-deployer.sh (password read from .env, never shown). The deployer must be the
# registry owner (deploy without ZYLO_ADMIN, or transfer ownership to it).
#
# Usage: scripts/zylo-admin.sh <local|bsc-testnet|bsc> status
#        scripts/zylo-admin.sh <network> approve-organizer <address> "<approval reference text>"
#        scripts/zylo-admin.sh <network> revoke-organizer  <address> "<reason text>"
#        scripts/zylo-admin.sh <network> transfer-admin    <new owner>   (new owner must call acceptOwnership)
# Only a keccak256 hash of the reference/reason text goes on-chain; keep the text itself off-chain.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
ENV_FILE="${ZYLO_ENV_FILE:-$ROOT/.env}"
die() { echo "✖ $*" >&2; exit 1; }
usage() { sed -n '5,10p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }

NETWORK="${1:-}"; CMD="${2:-}"
[[ "$NETWORK" =~ ^(local|bsc-testnet|bsc)$ && -n "$CMD" ]] || usage
[[ -f "$ENV_FILE" ]] || die "$ENV_FILE not found. Run scripts/create-deployer.sh first."
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
: "${ZYLO_DEPLOYER_KEYSTORE:?missing in .env}"
: "${ZYLO_DEPLOYER_ADDRESS:?missing in .env}"
: "${ZYLO_DEPLOYER_PASSWORD:?missing in .env}"
unset ETH_PASSWORD ETH_KEYSTORE ETH_KEYSTORE_ACCOUNT

case "$NETWORK" in
  local) RPC="${LOCAL_RPC_URL:-http://127.0.0.1:8545}" ;;
  bsc-testnet) RPC="${BSC_TESTNET_RPC_URL:-https://bsc-testnet-dataseed.bnbchain.org}" ;;
  bsc) RPC="${BSC_RPC_URL:-https://bsc-dataseed.bnbchain.org}" ;;
esac
CHAIN_ID="$(cast chain-id --rpc-url "$RPC")"
DEPLOYMENT="${ZYLO_DEPLOYMENTS_DIR:-$ROOT/contracts/deployments}/$CHAIN_ID.json"
[[ -f "$DEPLOYMENT" ]] || die "no deployment recorded at $DEPLOYMENT"
REGISTRY="$(jq -r .operatorRegistry "$DEPLOYMENT")"
OWNER="$(cast call "$REGISTRY" 'owner()(address)' --rpc-url "$RPC")"
echo "Network:   $NETWORK (chain $CHAIN_ID)"
echo "Registry:  $REGISTRY  owner $OWNER"
echo "Deployer:  $ZYLO_DEPLOYER_ADDRESS"

send() {
  local sig="$1"; shift
  [[ "$(echo "$OWNER" | tr 'A-F' 'a-f')" == "$(echo "$ZYLO_DEPLOYER_ADDRESS" | tr 'A-F' 'a-f')" ]] ||
    die "the deployer is not the registry owner, so it cannot do this"
  if [[ "$NETWORK" == "bsc" ]]; then
    [[ -t 0 ]] || die "mainnet admin actions need an interactive terminal for the confirmation"
    read -r -p "Send $sig on BNB Chain MAINNET (costs a little BNB gas)? Type 'yes': " ANSWER
    [[ "$ANSWER" == "yes" ]] || die "cancelled, nothing was sent"
  fi
  umask 077
  local pwdir; pwdir="$(mktemp -d)"
  # shellcheck disable=SC2064
  trap "rm -rf '$pwdir'" EXIT
  printf '%s' "$ZYLO_DEPLOYER_PASSWORD" >"$pwdir/pw"
  cast send "$REGISTRY" "$sig" "$@" --rpc-url "$RPC" \
    --keystore "$ZYLO_DEPLOYER_KEYSTORE" --password-file "$pwdir/pw" | grep -E '^(status|transactionHash|blockNumber|gasUsed) '
}

case "$CMD" in
  status)
    [[ -n "${3:-}" ]] && echo "Organizer $3 active: $(cast call "$REGISTRY" 'isActiveOperator(address)(bool)' "$3" --rpc-url "$RPC")"
    ;;
  approve-organizer)
    ADDR="${3:-}"; REF="${4:-}"
    [[ "$ADDR" =~ ^0x[0-9a-fA-F]{40}$ && -n "$REF" ]] || usage
    echo "Approving organizer $ADDR (reference hash $(cast keccak "$REF"))"
    send 'approveOperator(address,bytes32)' "$ADDR" "$(cast keccak "$REF")"
    ;;
  revoke-organizer)
    ADDR="${3:-}"; REF="${4:-}"
    [[ "$ADDR" =~ ^0x[0-9a-fA-F]{40}$ && -n "$REF" ]] || usage
    echo "Revoking organizer $ADDR: their events stop selling and anyone can cancel them for full refunds"
    send 'revokeOperator(address,bytes32)' "$ADDR" "$(cast keccak "$REF")"
    ;;
  transfer-admin)
    ADDR="${3:-}"
    [[ "$ADDR" =~ ^0x[0-9a-fA-F]{40}$ ]] || usage
    echo "Starting ownership transfer to $ADDR (it must then call acceptOwnership())"
    send 'transferOwnership(address)' "$ADDR"
    ;;
  *) usage ;;
esac
