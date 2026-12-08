#!/usr/bin/env bash
# Deploys the Zylo core with the deployer keystore created by scripts/create-deployer.sh,
# reading its password from .env. Foundry only reads keystore passwords from a regular file,
# so the password goes into a private temp file (mode 600, in a mode 700 folder) that is
# deleted when the script exits. It never appears on the command line.
#
# Usage: scripts/deploy-core.sh <local|bsc-testnet|bsc> [--dry-run]
#   --dry-run   simulate against the live chain without sending anything (no BNB spent)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
ENV_FILE="${ZYLO_ENV_FILE:-$ROOT/.env}"
die() { echo "✖ $*" >&2; exit 1; }

NETWORK="${1:-}"
MODE="${2:-}"
[[ "$NETWORK" =~ ^(local|bsc-testnet|bsc)$ ]] || die "usage: scripts/deploy-core.sh <local|bsc-testnet|bsc> [--dry-run]"
[[ -z "$MODE" || "$MODE" == "--dry-run" ]] || die "unknown option $MODE"

[[ -f "$ENV_FILE" ]] || die "$ENV_FILE not found. Run scripts/create-deployer.sh first."
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
: "${ZYLO_DEPLOYER_KEYSTORE:?missing in .env, run scripts/create-deployer.sh}"
: "${ZYLO_DEPLOYER_ADDRESS:?missing in .env}"
: "${ZYLO_DEPLOYER_PASSWORD:?missing in .env}"
[[ -f "$ZYLO_DEPLOYER_KEYSTORE" ]] || die "keystore $ZYLO_DEPLOYER_KEYSTORE not found"
# Empty optional settings must be unset, or the deploy script would try to parse "".
for v in ZYLO_ADMIN MOCK_HOLDERS AGENT_ID_REGISTRY BSCSCAN_API_KEY; do
  [[ -n "${!v:-}" ]] || unset "$v"
done
unset ETH_PASSWORD ETH_KEYSTORE ETH_KEYSTORE_ACCOUNT

case "$NETWORK" in
  local) RPC="${LOCAL_RPC_URL:-http://127.0.0.1:8545}" ;;
  bsc-testnet) RPC="${BSC_TESTNET_RPC_URL:-https://bsc-testnet-dataseed.bnbchain.org}" ;;
  bsc) RPC="${BSC_RPC_URL:-https://bsc-dataseed.bnbchain.org}" ;;
esac

CHAIN_ID="$(cast chain-id --rpc-url "$RPC")"
case "$NETWORK:$CHAIN_ID" in
  bsc:56 | bsc-testnet:97 | local:*) ;;
  *) die "RPC $RPC is chain $CHAIN_ID, which does not match '$NETWORK'" ;;
esac
BAL_WEI="$(cast balance "$ZYLO_DEPLOYER_ADDRESS" --rpc-url "$RPC")"
echo "Network:   $NETWORK (chain $CHAIN_ID) via $RPC"
echo "Deployer:  $ZYLO_DEPLOYER_ADDRESS  balance $(cast from-wei "$BAL_WEI") BNB"
echo "Admin:     ${ZYLO_ADMIN:-$ZYLO_DEPLOYER_ADDRESS (the deployer; set ZYLO_ADMIN in .env to change)}"

umask 077
PWDIR="$(mktemp -d)"
trap 'rm -rf "$PWDIR"' EXIT
printf '%s' "$ZYLO_DEPLOYER_PASSWORD" >"$PWDIR/pw"
unset ZYLO_DEPLOYER_PASSWORD

ARGS=(script contracts/script/DeployCore.s.sol --rpc-url "$RPC"
  --keystore "$ZYLO_DEPLOYER_KEYSTORE" --password-file "$PWDIR/pw" --sender "$ZYLO_DEPLOYER_ADDRESS")

if [[ "$MODE" == "--dry-run" ]]; then
  echo "Mode:      dry run (simulation only, nothing is sent)"
  forge "${ARGS[@]}"
  exit 0
fi

[[ "$BAL_WEI" != "0" ]] || die "the deployer has no BNB on $NETWORK. Fund $ZYLO_DEPLOYER_ADDRESS first."

if [[ "$NETWORK" == "bsc" ]]; then
  [[ -t 0 ]] || die "mainnet deploys need an interactive terminal for the confirmation"
  if [[ -n "${BSCSCAN_API_KEY:-}" ]]; then
    ARGS+=(--verify)
  else
    echo "Note:      BSCSCAN_API_KEY is not set, so the source will not be verified now (can be done later)."
  fi
  read -r -p "This deploys to BNB Chain MAINNET and spends real BNB. Type 'deploy' to continue: " ANSWER
  [[ "$ANSWER" == "deploy" ]] || die "cancelled, nothing was sent"
fi

forge "${ARGS[@]}" --broadcast

cat <<NEXT

Next steps:
  scripts/zylo-admin.sh $NETWORK approve-organizer <organizer wallet> "<how you approved them>"
  scripts/verify-bsc.sh            # mainnet: publish source on BscScan (needs BSCSCAN_API_KEY)
  ./bin/zylo doctor --network $NETWORK
NEXT
