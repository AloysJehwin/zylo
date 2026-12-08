#!/usr/bin/env bash
# Local demo chain for development: anvil + full Zylo deploy (mock Agent ID registry) + demo
# events. Runs in the foreground; Ctrl-C stops it. Uses anvil's public test keys only.
#
#   scripts/dev-chain.sh            # http://127.0.0.1:8545, writes contracts/deployments/31337.json
#   PORT=8550 ZYLO_DEPLOYMENTS_DIR=$PWD/contracts/deployments/dev2 scripts/dev-chain.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
PORT="${PORT:-8545}"
RPC="http://127.0.0.1:$PORT"
[[ -n "${ZYLO_DEPLOYMENTS_DIR:-}" ]] && mkdir -p "$ZYLO_DEPLOYMENTS_DIR"

# anvil default accounts (public test keys, never real funds)
DEPLOYER_PK=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 # #0 admin + organizer
HOLDERS=0x70997970C51812dc3A010C7d01b50e0d17dc79C8,0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC,0x90F79bf6EB2c4f870365E785982E1f101E93b906,0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65
SCANNER=0x976EA74026E726554dB657fA54763abd0C3a0aa9 # #6

anvil --port "$PORT" --silent &
ANVIL=$!
trap 'kill $ANVIL 2>/dev/null' EXIT
for _ in $(seq 50); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 0.2; done

unset ZYLO_ADMIN AGENT_ID_REGISTRY PAYMENT_TOKENS USD_STABLECOINS # local: fresh mock coins
MOCK_HOLDERS="$HOLDERS" forge script contracts/script/DeployCore.s.sol --rpc-url "$RPC" --broadcast \
  --private-key "$DEPLOYER_PK" >/dev/null
DEMO_SCANNER="$SCANNER" forge script contracts/script/SeedDemo.s.sol --rpc-url "$RPC" --broadcast \
  --private-key "$DEPLOYER_PK" >/dev/null

DEPLOYMENT="${ZYLO_DEPLOYMENTS_DIR:-contracts/deployments}/31337.json"
addr() { sed -n "s/.*\"$1\": *\"\(0x[0-9a-fA-F]*\)\".*/\1/p" "$DEPLOYMENT"; }

cat <<INFO
Zylo dev chain ready at $RPC (chain 31337)
Deployment: $DEPLOYMENT
  booking $(addr booking)
  rooms   $(addr rooms)
Demo events: 1 free meetup (cap 2/wallet), 2 paid concert 0.001 BNB, 3 tiny room (2 seats, waitlist),
  4 fictional match 0.002 BNB (cap 2, rooms, full refund until 3 h before, then settles),
  5 dollar night \$5 in any mock stablecoin (USDT/USDC/FDUSD; #0-#5 hold 1,000 of each)
Accounts (anvil test keys):
  #0 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266  admin + approved organizer
  #1-#4 Agent ID holders (mock): ${HOLDERS//,/ }
  #5 0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc  ordinary wallet (no Agent ID)
  #6 $SCANNER  venue scanner (all organizer events)
Ctrl-C to stop.
INFO
wait $ANVIL
