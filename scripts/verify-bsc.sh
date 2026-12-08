#!/usr/bin/env bash
# Verifies the recorded Zylo contracts on BscScan (needs an Etherscan/BscScan API key in .env as
# BSCSCAN_API_KEY). Read-only toward the chain; only submits source code to the explorer.
# Usage: scripts/verify-bsc.sh [bsc|bsc-testnet]      (default bsc)
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
die() { echo "✖ $*" >&2; exit 1; }
NETWORK="${1:-bsc}"
if [[ -f "${ZYLO_ENV_FILE:-$ROOT/.env}" ]]; then
  set -a
  # shellcheck disable=SC1090
  . "${ZYLO_ENV_FILE:-$ROOT/.env}"
  set +a
fi
[[ -n "${BSCSCAN_API_KEY:-}" ]] || die "set BSCSCAN_API_KEY in .env (free key from etherscan.io works for BSC)"
case "$NETWORK" in
  bsc) CHAIN=56; RPC="${BSC_RPC_URL:-https://bsc-dataseed.bnbchain.org}" ;;
  bsc-testnet) CHAIN=97; RPC="${BSC_TESTNET_RPC_URL:-https://bsc-testnet-dataseed.bnbchain.org}" ;;
  *) die "usage: scripts/verify-bsc.sh [bsc|bsc-testnet]" ;;
esac
D="$ROOT/contracts/deployments/$CHAIN.json"
[[ -f "$D" ]] || die "no deployment recorded at $D"
for pair in "operatorRegistry:contracts/src/core/OperatorRegistry.sol:OperatorRegistry" \
  "agentIdProbe:contracts/src/probe/AgentIdProbe.sol:AgentIdProbe" \
  "booking:contracts/src/booking/ZyloBooking.sol:ZyloBooking" \
  "rooms:contracts/src/booking/ZyloRooms.sol:ZyloRooms"; do
  key="${pair%%:*}"; target="${pair#*:}"
  addr="$(jq -r ".$key // empty" "$D")"
  [[ -n "$addr" ]] || { echo "skip $key (not in deployment)"; continue; }
  echo "== $key $addr"
  forge verify-contract "$addr" "$target" --chain "$CHAIN" --rpc-url "$RPC" \
    --guess-constructor-args --etherscan-api-key "$BSCSCAN_API_KEY" --watch || echo "  (verification of $key failed; see above)"
done
