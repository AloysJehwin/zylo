#!/usr/bin/env bash
# Creates the Zylo deployer wallet in one step:
#   1. generates a random 32-character password,
#   2. creates an encrypted Foundry keystore with it (plain EOA),
#   3. checks that the password really opens the keystore,
#   4. saves the password to the macOS Keychain and to the local .env (gitignored, mode 600).
# The password and the private key are never printed. Only the new address is shown.
#
# Usage: scripts/create-deployer.sh [account-name]      (default: zylo-deployer)
# Overrides (used by tests): FOUNDRY_KEYSTORES, ZYLO_ENV_FILE, ZYLO_KEYCHAIN (keychain file path)
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ACCOUNT="${1:-zylo-deployer}"
KEYSTORE_DIR="${FOUNDRY_KEYSTORES:-$HOME/.foundry/keystores}"
KEYSTORE="$KEYSTORE_DIR/$ACCOUNT"
ENV_FILE="${ZYLO_ENV_FILE:-$ROOT/.env}"
KEYCHAIN_SERVICE="zylo-deployer-keystore-$ACCOUNT"
KEYCHAIN_FILE="${ZYLO_KEYCHAIN:-}"

die() { echo "✖ $*" >&2; exit 1; }

[[ "$ACCOUNT" =~ ^[A-Za-z0-9_-]+$ ]] || die "account name may only contain letters, digits, - and _"
command -v cast >/dev/null || die "cast not found (install Foundry)"
command -v openssl >/dev/null || die "openssl not found"
[[ -e "$KEYSTORE" ]] && die "Keystore $KEYSTORE already exists. Refusing to overwrite it (that would destroy the key)."
if [[ -f "$ENV_FILE" ]] && grep -q '^ZYLO_DEPLOYER_PASSWORD=' "$ENV_FILE"; then
  die "$ENV_FILE already contains ZYLO_DEPLOYER_PASSWORD. Refusing to overwrite it."
fi
if [[ "$ENV_FILE" == "$ROOT/"* ]]; then
  git -C "$ROOT" check-ignore -q "$ENV_FILE" || die "$ENV_FILE is not gitignored; refusing to write a secret into it."
fi

# If anything fails after the keystore exists but before its password is saved, remove the
# brand-new (empty, unfunded) keystore so no wallet is left without a recorded password.
CREATED=0
SAVED=0
PWDIR=""
cleanup() {
  [[ -n "$PWDIR" ]] && rm -rf "$PWDIR"
  if [[ $CREATED -eq 1 && $SAVED -eq 0 && -f "$KEYSTORE" ]]; then
    rm -f "$KEYSTORE"
    echo "✖ Failed before the password was saved; removed the unfunded keystore. Nothing to clean up." >&2
  fi
}
trap cleanup EXIT

# 32 random alphanumeric characters (~190 bits). Alphanumeric keeps .env and Keychain quoting trivial.
PASS="$(openssl rand -base64 64 | LC_ALL=C tr -dc 'A-Za-z0-9' | head -c 32)"
[[ ${#PASS} -eq 32 ]] || die "password generation failed"

mkdir -p "$KEYSTORE_DIR"
# CAST_PASSWORD hands the password over through the environment, not the command line.
OUT="$(CAST_PASSWORD="$PASS" cast wallet new "$KEYSTORE_DIR" "$ACCOUNT" --eoa 2>&1)" || die "cast wallet new failed"
[[ -f "$KEYSTORE" ]] || die "keystore file was not created"
CREATED=1
chmod 600 "$KEYSTORE"

ADDR="$(printf '%s\n' "$OUT" | grep -oE '0x[0-9a-fA-F]{40}' | head -n 1 || true)"
unset OUT
[[ -n "$ADDR" ]] || die "could not read the new address from cast's output"
ADDR="$(cast to-check-sum-address "$ADDR")"

# Prove the generated password opens the keystore before saving anything. Foundry only reads
# passwords from a regular file, so use a private temp file that the EXIT trap deletes.
PWDIR="$(mktemp -d)"
printf '%s' "$PASS" >"$PWDIR/pw"
OPENED="$(cast wallet address --keystore "$KEYSTORE" --password-file "$PWDIR/pw" 2>/dev/null || true)"
rm -rf "$PWDIR"
PWDIR=""
[[ "$OPENED" == "$ADDR" ]] || die "the new keystore did not open with its password (got '${OPENED:-nothing}')"

# Keychain copy. The command goes to `security` on stdin so the password never shows in process args.
KC_ARGS=()
[[ -n "$KEYCHAIN_FILE" ]] && KC_ARGS=("$KEYCHAIN_FILE")
KC_SUFFIX=""
[[ -n "$KEYCHAIN_FILE" ]] && KC_SUFFIX=" \"$KEYCHAIN_FILE\""
printf 'add-generic-password -U -a "%s" -s "%s" -l "%s" -w "%s"%s\n' \
  "$USER" "$KEYCHAIN_SERVICE" "Zylo deployer keystore password ($ACCOUNT)" "$PASS" "$KC_SUFFIX" |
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
  echo "# Zylo deployer, created $(date -u +%Y-%m-%dT%H:%M:%SZ) by scripts/create-deployer.sh"
  echo "ZYLO_DEPLOYER_ACCOUNT=$ACCOUNT"
  echo "ZYLO_DEPLOYER_KEYSTORE=$KEYSTORE"
  echo "ZYLO_DEPLOYER_ADDRESS=$ADDR"
  echo "ZYLO_DEPLOYER_PASSWORD=$PASS"
} >>"$ENV_FILE"
grep -q "^ZYLO_DEPLOYER_PASSWORD=$PASS\$" "$ENV_FILE" || die "could not write the password to $ENV_FILE"
SAVED=1
unset PASS

echo "✔ Deployer wallet created"
echo "  Address:   $ADDR"
echo "  Keystore:  $KEYSTORE (encrypted)"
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
echo "Next: send ~0.005 BNB on BNB Smart Chain (BEP20) to $ADDR"
echo "Back up the keystore file and the password together. Without both, the wallet cannot be recovered."
