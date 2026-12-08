#!/usr/bin/env bash
# Rebuild the organizer console and the guest web app for BNB Smart Chain mainnet and deploy
# both to Vercel production.
#
#   scripts/deploy-web.sh                 # both sites
#   scripts/deploy-web.sh console         # organizer console only
#   scripts/deploy-web.sh guest           # guest app only
#   scripts/deploy-web.sh --preview       # preview deployments instead of production
#
# Sites (static single-page apps; apps/*/vercel.json sends unknown paths to index.html):
#   organizer console  apps/web    -> https://zylo-console.vercel.app
#   guest app          apps/mobile -> https://zylo-guest.vercel.app  (expo export --clear)
#
# Both apps read contracts/deployments/56.json at build time, so run this after
# scripts/deploy-core.sh bsc has written it. Without that file the script stops; pass
# --allow-missing-deployment to ship the "Zylo is getting ready" build anyway.
#
# Needs: Node 24 (nvm), pnpm, and the Vercel CLI logged in once (`npx vercel login`, you run it).
# Env: ZYLO_CONSOLE_PROJECT  Vercel project for the console (default zylo-console)
#      ZYLO_GUEST_PROJECT    Vercel project for the guest app (default zylo-guest)
#      ZYLO_CONSOLE_URL      console production address (default https://zylo-console.vercel.app)
#      ZYLO_GUEST_URL        guest production address, used for room invite links
#                            (default https://zylo-guest.vercel.app)
#      ZYLO_RPC_URL          optional custom RPC for both apps (turns the guest app's backup RPCs off)
#      VERCEL_SCOPE          optional Vercel team slug (default: the CLI's current scope)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

CONSOLE_PROJECT="${ZYLO_CONSOLE_PROJECT:-zylo-console}"
GUEST_PROJECT="${ZYLO_GUEST_PROJECT:-zylo-guest}"
CONSOLE_URL="${ZYLO_CONSOLE_URL:-https://zylo-console.vercel.app}"
GUEST_URL="${ZYLO_GUEST_URL:-https://zylo-guest.vercel.app}"
CONSOLE_URL="${CONSOLE_URL%/}"
GUEST_URL="${GUEST_URL%/}"
OFFICIAL_AGENT_ID_REGISTRY=0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F

PROD=1
ALLOW_MISSING=0
DO_CONSOLE=0
DO_GUEST=0
for arg in "$@"; do
  case "$arg" in
    console) DO_CONSOLE=1 ;;
    guest) DO_GUEST=1 ;;
    --preview) PROD=0 ;;
    --allow-missing-deployment) ALLOW_MISSING=1 ;;
    -h | --help) sed -n '2,26p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown argument: $arg (see --help)" >&2; exit 1 ;;
  esac
done
if [[ $DO_CONSOLE -eq 0 && $DO_GUEST -eq 0 ]]; then
  DO_CONSOLE=1
  DO_GUEST=1
fi

# --- toolchain ---------------------------------------------------------------------------------
NVM_SH="${NVM_DIR:-$HOME/.nvm}/nvm.sh"
if [[ -s "$NVM_SH" ]]; then
  set +u
  # shellcheck disable=SC1090
  . "$NVM_SH"
  nvm use 24 >/dev/null
  set -u
fi
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' 2>/dev/null; then
  echo "Node 24 is required (nvm install 24)." >&2
  exit 1
fi

if command -v vercel >/dev/null 2>&1; then
  VERCEL=(vercel)
else
  VERCEL=(npx --yes vercel)
fi
if ! "${VERCEL[@]}" whoami >/dev/null 2>&1; then
  echo "The Vercel CLI is not logged in. Run this once yourself, then retry:" >&2
  echo "  npx vercel login" >&2
  exit 1
fi

# --- mainnet deployment file -------------------------------------------------------------------
DEPLOYMENT="$ROOT/contracts/deployments/56.json"
if [[ -f "$DEPLOYMENT" ]]; then
  if ! node -e '
    const d = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    const fail = (m) => { console.error("contracts/deployments/56.json: " + m); process.exit(1); };
    if (Number(d.chainId) !== 56) fail("chainId is " + d.chainId + ", expected 56");
    if (d.mockAgentIdRegistry === true) fail("uses a mock Agent ID registry");
    if (String(d.agentIdRegistry).toLowerCase() !== process.argv[2].toLowerCase())
      fail("agentIdRegistry is not the official Agent ID registry");
    if (!d.booking || !d.rooms) fail("booking or rooms address missing");
  ' "$DEPLOYMENT" "$OFFICIAL_AGENT_ID_REGISTRY"; then
    echo "Refusing to deploy: the apps would refuse this deployment at runtime." >&2
    exit 1
  fi
  echo "Using contracts/deployments/56.json"
elif [[ $ALLOW_MISSING -eq 1 ]]; then
  echo "No contracts/deployments/56.json: the sites will show \"Zylo is getting ready\"." >&2
else
  echo "No contracts/deployments/56.json yet. Deploy first (scripts/deploy-core.sh bsc), or pass" >&2
  echo "--allow-missing-deployment to ship the \"Zylo is getting ready\" build." >&2
  exit 1
fi

# --- build + deploy ----------------------------------------------------------------------------
if [[ $PROD -eq 1 ]]; then TARGET=(--prod); else TARGET=(--target preview); fi

# deploy <app dir> <dist dir> <vercel project> <production url> <deep path to check>
deploy() {
  local app="$1" dist="$2" project="$3" url="$4" deep="$5" out deployment code
  cp "$app/vercel.json" "$dist/vercel.json"
  echo "Deploying $dist to Vercel project $project..."
  out="$("${VERCEL[@]}" deploy "$dist" --yes "${TARGET[@]}" --project "$project" \
    ${VERCEL_SCOPE:+--scope "$VERCEL_SCOPE"} --format json)"
  deployment="$(node -e 'const o = JSON.parse(process.argv[1]); console.log(o.deployment?.url ?? o.url ?? "")' "$out" 2>/dev/null || true)"
  [[ -n "$deployment" && "$deployment" != http* ]] && deployment="https://$deployment"
  echo "  deployment: ${deployment:-(see vercel ls $project)}"
  if [[ $PROD -eq 0 ]]; then
    echo "  preview only (Vercel may ask you to sign in to view it); production is unchanged."
    return
  fi
  for path in / "$deep"; do
    code="$(curl -s -o /dev/null -w '%{http_code}' "$url$path" || true)"
    if [[ "$code" != 200 ]]; then
      echo "  $url$path answered $code, expected 200" >&2
      exit 1
    fi
  done
  if [[ "$(curl -s "$url/")" != "$(cat "$dist/index.html")" ]]; then
    echo "  warning: $url/ does not serve the index.html just built yet; check again in a minute." >&2
  fi
  echo "  live: $url (checked / and $deep)"
}

if [[ $DO_CONSOLE -eq 1 ]]; then
  echo "Building the organizer console (bsc)..."
  VITE_ZYLO_NETWORK=bsc VITE_RPC_URL="${ZYLO_RPC_URL:-}" pnpm web:build
  deploy apps/web apps/web/dist "$CONSOLE_PROJECT" "$CONSOLE_URL" /events/1
fi

if [[ $DO_GUEST -eq 1 ]]; then
  echo "Building the guest app (bsc, expo export --clear)..."
  # ZYLO_DEPLOYMENTS_DIR is dropped so the build reads contracts/deployments, never a dev folder.
  env -u ZYLO_DEPLOYMENTS_DIR \
    EXPO_PUBLIC_ZYLO_NETWORK=bsc \
    EXPO_PUBLIC_RPC_URL="${ZYLO_RPC_URL:-}" \
    EXPO_PUBLIC_APP_URL="$GUEST_URL" \
    pnpm mobile:export
  deploy apps/mobile apps/mobile/dist "$GUEST_PROJECT" "$GUEST_URL" /room/1
fi

echo "Done."
[[ $DO_CONSOLE -eq 1 ]] && echo "  organizer console: $CONSOLE_URL"
[[ $DO_GUEST -eq 1 ]] && echo "  guest app:         $GUEST_URL (room invites: $GUEST_URL/room/<id>)"
exit 0
