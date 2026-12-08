#!/usr/bin/env bash
# Publish the Zylo guest app with EAS Update so anyone with Expo Go (Android) can open it from a
# link or QR code, without installing an APK.
#
#   scripts/publish-expo-go.sh                     # mainnet, channel "production"
#   scripts/publish-expo-go.sh "Fix ticket list"   # custom update message
#
# Needs: Node 24 (nvm), `npx eas-cli login` once (the project is @aloysjehwin/zylo, see
# apps/mobile/app.config.js). Expo Go only runs updates built for its own SDK, so this publishes
# with the exposdk:<SDK> runtime (ZYLO_EXPO_GO=1); native APK builds use the app-version runtime and
# are not affected. On iOS, Expo Go only opens projects of the signed-in Expo account, so iPhone
# guests use the web app (https://zylo-guest.vercel.app) instead.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/apps/mobile"
NETWORK="${NETWORK:-bsc}"
CHANNEL="${CHANNEL:-production}"
MESSAGE="${1:-Zylo $(git -C "$ROOT" rev-parse --short HEAD)}"

case "$NETWORK" in
  bsc) CHAIN_ID=56 ;;
  bsc-testnet) CHAIN_ID=97 ;;
  *) echo "NETWORK must be bsc or bsc-testnet (Expo Go can't reach a local chain)" >&2; exit 1 ;;
esac
[[ -f "$ROOT/contracts/deployments/$CHAIN_ID.json" ]] ||
  { echo "No contracts/deployments/$CHAIN_ID.json: deploy Zylo on $NETWORK first (docs/LAUNCH.md)." >&2; exit 1; }

export ZYLO_EXPO_GO=1
export EXPO_PUBLIC_ZYLO_NETWORK="$NETWORK"
export EXPO_PUBLIC_APP_URL="${EXPO_PUBLIC_APP_URL:-https://zylo-guest.vercel.app}"
export NODE_ENV=production

cd "$APP"
PROJECT_ID="$(node -p "require('./app.config.js')().expo.extra.eas.projectId")"
OWNER="$(node -p "require('./app.config.js')().expo.owner")"
SDK_MAJOR="$(node -p "require('expo/package.json').version.split('.')[0]")"

echo "==> Publishing to EAS Update ($NETWORK, channel $CHANNEL, runtime exposdk:$SDK_MAJOR.0.0)"
npx -y eas-cli@latest update --channel "$CHANNEL" --message "$MESSAGE" --platform android --environment production \
  --clear-cache --non-interactive

LINK="exp://u.expo.dev/$PROJECT_ID?channel-name=$CHANNEL&runtime-version=exposdk:$SDK_MAJOR.0.0"
echo
echo "Expo Go link: $LINK"
echo "QR code:      https://qr.expo.dev/eas-update?projectId=$PROJECT_ID&runtimeVersion=exposdk:$SDK_MAJOR.0.0&channel=$CHANNEL"
echo "Project:      https://expo.dev/accounts/$OWNER/projects/zylo/updates"
