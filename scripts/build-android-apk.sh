#!/usr/bin/env bash
# Build an installable Android APK of the Zylo guest app on this machine (no Expo account needed).
#
#   scripts/build-android-apk.sh                # mainnet (bsc): needs contracts/deployments/56.json
#   NETWORK=local RPC_URL=http://127.0.0.1:8549 DEPLOYMENTS_DIR=contracts/deployments/dev-mobile \
#     scripts/build-android-apk.sh              # test build against a local dev chain
#
# Signing: scripts/create-android-keystore.sh makes your own key and records it in .env
# (ZYLO_ANDROID_KEYSTORE, ZYLO_ANDROID_KEY_ALIAS, ZYLO_ANDROID_KEYSTORE_PASSWORD); this script then
# signs with it without asking. Set ZYLO_ANDROID_KEYSTORE yourself to use another key (it asks for
# the password unless ZYLO_ANDROID_KEYSTORE_PASSWORD is set). With no key at all the APK is signed
# with the debug key: fine to try on your own phone, but don't hand it out, because later versions
# signed with a real key can't update it.
#
# Needs: Node 24 (nvm), JDK 17, Android SDK (ANDROID_HOME or ~/Library/Android/sdk).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/apps/mobile"
NETWORK="${NETWORK:-bsc}"
OUT_DIR="$APP/dist-android"

case "$NETWORK" in
  bsc) CHAIN_ID=56 ;;
  bsc-testnet) CHAIN_ID=97 ;;
  local) CHAIN_ID=31337 ;;
  *) echo "NETWORK must be bsc, bsc-testnet or local" >&2; exit 1 ;;
esac

DEPLOYMENTS_DIR="${DEPLOYMENTS_DIR:-contracts/deployments}"
case "$DEPLOYMENTS_DIR" in /*) ;; *) DEPLOYMENTS_DIR="$ROOT/$DEPLOYMENTS_DIR" ;; esac
if [[ ! -f "$DEPLOYMENTS_DIR/$CHAIN_ID.json" ]]; then
  echo "No $DEPLOYMENTS_DIR/$CHAIN_ID.json: deploy Zylo on $NETWORK first (docs/LAUNCH.md), then build." >&2
  exit 1
fi

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
if [[ -z "${JAVA_HOME:-}" ]] && [[ -x /usr/libexec/java_home ]]; then
  JAVA_HOME="$(/usr/libexec/java_home -v 17 2>/dev/null || true)"
  export JAVA_HOME
fi
[[ -d "$ANDROID_HOME" ]] || { echo "Android SDK not found at $ANDROID_HOME" >&2; exit 1; }
[[ -n "${JAVA_HOME:-}" ]] || { echo "JDK 17 not found (set JAVA_HOME)" >&2; exit 1; }

# The signing key made by scripts/create-android-keystore.sh is recorded in .env. Only these three
# values are read from it (the file isn't sourced), and the environment wins over .env.
ENV_FILE="${ZYLO_ENV_FILE:-$ROOT/.env}"
env_get() { [[ -f "$ENV_FILE" ]] && grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- || true; }
ZYLO_ANDROID_KEYSTORE="${ZYLO_ANDROID_KEYSTORE:-$(env_get ZYLO_ANDROID_KEYSTORE)}"
ZYLO_ANDROID_KEY_ALIAS="${ZYLO_ANDROID_KEY_ALIAS:-$(env_get ZYLO_ANDROID_KEY_ALIAS)}"
ZYLO_ANDROID_KEYSTORE_PASSWORD="${ZYLO_ANDROID_KEYSTORE_PASSWORD:-$(env_get ZYLO_ANDROID_KEYSTORE_PASSWORD)}"

export EXPO_PUBLIC_ZYLO_NETWORK="$NETWORK"
export ZYLO_DEPLOYMENTS_DIR="$DEPLOYMENTS_DIR"
[[ -n "${RPC_URL:-}" ]] && export EXPO_PUBLIC_RPC_URL="$RPC_URL"
export NODE_ENV=production

cd "$APP"
echo "==> Generating the native Android project (apps/mobile/android, not committed)"
npx expo prebuild --platform android --clean --no-install

PROPS="$APP/android/gradle.properties"
SIGNED=debug
if [[ -n "${ZYLO_ANDROID_KEYSTORE:-}" ]]; then
  [[ -f "$ZYLO_ANDROID_KEYSTORE" ]] || { echo "Keystore not found: $ZYLO_ANDROID_KEYSTORE" >&2; exit 1; }
  ALIAS="${ZYLO_ANDROID_KEY_ALIAS:-zylo-upload}"
  STORE_PW="${ZYLO_ANDROID_KEYSTORE_PASSWORD:-}"
  if [[ -z "$STORE_PW" ]]; then
    read -r -s -p "Keystore password for $ZYLO_ANDROID_KEYSTORE: " STORE_PW; echo
  fi
  # The injected signing properties override the template's debug signing for release builds.
  # They live only in the generated (git-ignored) android/ folder and are removed after the build.
  cp "$PROPS" "$PROPS.orig"
  trap 'mv -f "$PROPS.orig" "$PROPS" 2>/dev/null || true' EXIT
  chmod 600 "$PROPS"
  # The generated file has no newline at its end: start on a fresh line, or the first property
  # would be glued to the template's last one (expo.inlineModules.watchedDirectories=[]).
  {
    echo ""
    echo "android.injected.signing.store.file=$ZYLO_ANDROID_KEYSTORE"
    echo "android.injected.signing.store.password=$STORE_PW"
    echo "android.injected.signing.key.alias=$ALIAS"
    echo "android.injected.signing.key.password=$STORE_PW"
  } >> "$PROPS"
  unset STORE_PW
  SIGNED=release
fi

echo "==> Building the release APK ($NETWORK, signed with the $SIGNED key)"
# Phones only: 32- and 64-bit ARM (emulator-only x86 builds are skipped; smaller APK, faster build).
(cd android && ./gradlew --no-daemon assembleRelease -PreactNativeArchitectures=armeabi-v7a,arm64-v8a)

VERSION="$(node -p "require('./app.config.js')().expo.version")"
mkdir -p "$OUT_DIR"
# (An `&&` inside $(...) would make this assignment fail under set -e for release builds.)
SUFFIX=""
[[ $SIGNED == debug ]] && SUFFIX="-test"
DEST="$OUT_DIR/zylo-$VERSION-$NETWORK$SUFFIX.apk"
cp android/app/build/outputs/apk/release/app-release.apk "$DEST"
echo
echo "APK: $DEST"
[[ $SIGNED == debug ]] && echo "Signed with the debug key: for your own testing only."
echo "Install on a USB-connected phone: adb install -r \"$DEST\""
