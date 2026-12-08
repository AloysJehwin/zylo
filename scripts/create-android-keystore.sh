#!/usr/bin/env bash
# Creates the signing key for Android builds of the Zylo guest app in one step:
#   1. generates a random 32-character password,
#   2. creates the keystore with it (PKCS12, RSA 4096, valid ~27 years),
#   3. checks that the password really opens the keystore,
#   4. saves the password to the macOS Keychain and to the local .env (gitignored, mode 600),
#      next to ZYLO_ANDROID_KEYSTORE and ZYLO_ANDROID_KEY_ALIAS, so scripts/build-android-apk.sh
#      signs with it without asking.
# The password is never printed. Every future update of the app must be signed with this same
# key: back up the keystore file and the password together.
#
#   scripts/create-android-keystore.sh            # writes ~/.zylo/zylo-upload.jks
# Overrides (used by tests): ZYLO_KEYSTORE_DIR, ZYLO_ENV_FILE, ZYLO_KEYCHAIN (keychain file path)
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIR="${ZYLO_KEYSTORE_DIR:-$HOME/.zylo}"
FILE="$DIR/zylo-upload.jks"
ALIAS="zylo-upload"
ENV_FILE="${ZYLO_ENV_FILE:-$ROOT/.env}"
KEYCHAIN_SERVICE="zylo-android-keystore-$ALIAS"
KEYCHAIN_FILE="${ZYLO_KEYCHAIN:-}"

die() { echo "✖ $*" >&2; exit 1; }

command -v keytool >/dev/null || die "keytool not found (install JDK 17)"
command -v openssl >/dev/null || die "openssl not found"
[[ -e "$FILE" ]] && die "$FILE already exists. Not overwriting it (that would lock you out of app updates)."
if [[ -f "$ENV_FILE" ]] && grep -q '^ZYLO_ANDROID_KEYSTORE_PASSWORD=' "$ENV_FILE"; then
  die "$ENV_FILE already contains ZYLO_ANDROID_KEYSTORE_PASSWORD. Refusing to overwrite it."
fi
if [[ "$ENV_FILE" == "$ROOT/"* ]]; then
  git -C "$ROOT" check-ignore -q "$ENV_FILE" || die "$ENV_FILE is not gitignored; refusing to write a secret into it."
fi

# If anything fails after the keystore exists but before its password is saved, remove the
# brand-new keystore: nothing has been signed with it yet.
CREATED=0
SAVED=0
cleanup() {
  if [[ $CREATED -eq 1 && $SAVED -eq 0 && -f "$FILE" ]]; then
    rm -f "$FILE"
    echo "✖ Failed before the password was saved; removed the new keystore. Nothing to clean up." >&2
  fi
}
trap cleanup EXIT

# 32 random alphanumeric characters (~190 bits). Alphanumeric keeps .env and Keychain quoting trivial.
ZYLO_KS_PW="$(openssl rand -base64 64 | LC_ALL=C tr -dc 'A-Za-z0-9' | head -c 32)"
[[ ${#ZYLO_KS_PW} -eq 32 ]] || die "password generation failed"
# keytool reads the password from this variable (-storepass:env), never from the command line.
export ZYLO_KS_PW

mkdir -p "$DIR"
chmod 700 "$DIR"
keytool -genkeypair -storetype PKCS12 -keystore "$FILE" -alias "$ALIAS" \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Zylo, O=Zylo" \
  -storepass:env ZYLO_KS_PW -keypass:env ZYLO_KS_PW >/dev/null 2>&1 || die "keytool could not create the keystore"
[[ -f "$FILE" ]] || die "keystore file was not created"
CREATED=1
chmod 600 "$FILE"

# Prove the generated password opens the keystore and holds the key before saving anything.
keytool -list -keystore "$FILE" -alias "$ALIAS" -storepass:env ZYLO_KS_PW >/dev/null 2>&1 ||
  die "the new keystore did not open with its password"

# Keychain copy. The command goes to `security` on stdin so the password never shows in process args.
KC_ARGS=()
[[ -n "$KEYCHAIN_FILE" ]] && KC_ARGS=("$KEYCHAIN_FILE")
KC_SUFFIX=""
[[ -n "$KEYCHAIN_FILE" ]] && KC_SUFFIX=" \"$KEYCHAIN_FILE\""
printf 'add-generic-password -U -a "%s" -s "%s" -l "%s" -w "%s"%s\n' \
  "$USER" "$KEYCHAIN_SERVICE" "Zylo Android keystore password ($ALIAS)" "$ZYLO_KS_PW" "$KC_SUFFIX" |
  security -i >/dev/null 2>&1 || true
if security find-generic-password -a "$USER" -s "$KEYCHAIN_SERVICE" ${KC_ARGS[@]+"${KC_ARGS[@]}"} >/dev/null 2>&1; then
  KEYCHAIN_OK="yes"
else
  KEYCHAIN_OK="no"
fi

# .env copy (seeded from .env.example if it does not exist yet).
if [[ ! -f "$ENV_FILE" && "$ENV_FILE" == "$ROOT/.env" && -f "$ROOT/.env.example" ]]; then
  cp "$ROOT/.env.example" "$ENV_FILE"
fi
touch "$ENV_FILE"
chmod 600 "$ENV_FILE"
{
  echo ""
  echo "# Zylo Android signing key, created $(date -u +%Y-%m-%dT%H:%M:%SZ) by scripts/create-android-keystore.sh"
  echo "ZYLO_ANDROID_KEYSTORE=$FILE"
  echo "ZYLO_ANDROID_KEY_ALIAS=$ALIAS"
  echo "ZYLO_ANDROID_KEYSTORE_PASSWORD=$ZYLO_KS_PW"
} >>"$ENV_FILE"
grep -q "^ZYLO_ANDROID_KEYSTORE_PASSWORD=$ZYLO_KS_PW\$" "$ENV_FILE" || die "could not write the password to $ENV_FILE"
SAVED=1
unset ZYLO_KS_PW

echo "✔ Android signing key created"
echo "  Keystore:  $FILE (alias $ALIAS)"
if [[ "$ENV_FILE" == "$ROOT/"* ]]; then
  echo "  Password:  saved to $ENV_FILE (mode 600, gitignored)"
else
  echo "  Password:  saved to $ENV_FILE (mode 600)"
fi
if [[ "$KEYCHAIN_OK" == "yes" ]]; then
  echo "             and to the macOS Keychain, item \"$KEYCHAIN_SERVICE\""
else
  echo "  ! Could not save it to the macOS Keychain. The .env copy is the only one: back it up."
fi
echo ""
echo "Build a signed APK with: scripts/build-android-apk.sh"
echo "Back up the keystore file and the password together. Without both, the app can never be updated."
