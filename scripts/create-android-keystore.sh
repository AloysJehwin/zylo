#!/usr/bin/env bash
# Create the signing key for Android builds of the Zylo guest app. Run it yourself: keytool asks
# you for a password, which nothing in this repo stores. Keep the file and the password safe:
# every future update of the app must be signed with this same key.
#
#   scripts/create-android-keystore.sh            # writes ~/.zylo/zylo-upload.jks
set -euo pipefail

DIR="${ZYLO_KEYSTORE_DIR:-$HOME/.zylo}"
FILE="$DIR/zylo-upload.jks"
ALIAS="zylo-upload"

if [[ -e "$FILE" ]]; then
  echo "$FILE already exists. Not overwriting it." >&2
  exit 1
fi
mkdir -p "$DIR"
chmod 700 "$DIR"

keytool -genkeypair -v -storetype PKCS12 -keystore "$FILE" -alias "$ALIAS" \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Zylo, O=Zylo"
chmod 600 "$FILE"

echo
echo "Keystore: $FILE (alias $ALIAS). Back it up somewhere safe."
echo "Build a signed APK with:"
echo "  ZYLO_ANDROID_KEYSTORE=$FILE scripts/build-android-apk.sh"
