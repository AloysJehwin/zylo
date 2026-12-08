#!/usr/bin/env bash
# Rebuild the organizer console and the guest web app for BNB Smart Chain mainnet and deploy
# both to Vercel production.
#
#   scripts/deploy-web.sh                 # both sites
#   scripts/deploy-web.sh console         # organizer console only
#   scripts/deploy-web.sh guest           # guest app only
#   scripts/deploy-web.sh --preview       # preview deployments instead of production
#
# Sites (static single-page apps; apps/*/vercel.json sends unknown page paths to index.html):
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

STAGE_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/zylo-deploy-web.XXXXXX")"
trap 'rm -rf "$STAGE_ROOT"' EXIT

# The sites go up as prebuilt Build Output API folders (.vercel/output/static + config.json), not
# as plain folders: Vercel's upload and its remote static build both skip every path containing
# node_modules or .pnp*, and Expo's web export keeps fonts and images under
# assets/__node_modules/.pnpm/<package>/node_modules/... A plain upload would serve index.html
# for those files. The routes come from the app's vercel.json (rewrites and headers).
#
# stage <app dir> <dist dir> <stage dir>
stage() {
  local app="$1" dist="$2" out="$3/.vercel/output"
  mkdir -p "$out"
  cp -R "$dist" "$out/static"
  # shellcheck disable=SC2016 # "$schema" below is a JSON key in JavaScript, not a shell variable
  node -e '
    const fs = require("node:fs");
    const [vercelJson, configJson] = process.argv.slice(1);
    const v = JSON.parse(fs.readFileSync(vercelJson, "utf8"));
    for (const key of Object.keys(v)) {
      if (!["$schema", "rewrites", "headers"].includes(key)) throw new Error(vercelJson + ": " + key + " is not supported here");
    }
    // Sources must be plain regex-style paths such as "/((?!assets/).*)": they then mean the same
    // to vercel.json (path-to-regexp) and to a Build Output API route.
    const src = (s) => {
      if (!/^\/[A-Za-z0-9_\-/.()*?!|]*$/.test(s) || /:/.test(s)) throw new Error(vercelJson + ": unsupported source " + s);
      new RegExp(s);
      return "^" + s + "$";
    };
    const routes = [
      ...(v.headers ?? []).map((h) => ({
        src: src(h.source),
        headers: Object.fromEntries(h.headers.map((x) => [x.key, x.value])),
        continue: true,
      })),
      { handle: "filesystem" },
      ...(v.rewrites ?? []).map((r) => ({ src: src(r.source), dest: r.destination })),
    ];
    fs.writeFileSync(configJson, JSON.stringify({ version: 3, routes }, null, 2) + "\n");
  ' "$app/vercel.json" "$out/config.json"
}

# Every built file must come back byte for byte; a missing file would get index.html instead.
# check_files <dist dir> <url>
check_files() {
  node -e '
    const fs = require("node:fs"), path = require("node:path");
    const [dist, base] = process.argv.slice(1);
    const files = [];
    (function walk(dir) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else files.push(path.relative(dist, p).split(path.sep).join("/"));
      }
    })(dist);
    const bad = [];
    let next = 0;
    async function worker() {
      while (next < files.length) {
        const rel = files[next++];
        const url = base + "/" + rel.split("/").map(encodeURIComponent).join("/");
        try {
          const res = await fetch(url);
          const body = Buffer.from(await res.arrayBuffer());
          const local = fs.readFileSync(path.join(dist, rel));
          if (res.status !== 200 || !body.equals(local)) bad.push(rel + " (" + res.status + ", " + body.length + " bytes)");
        } catch (e) {
          bad.push(rel + " (" + e.message + ")");
        }
      }
    }
    Promise.all(Array.from({ length: 8 }, worker)).then(() => {
      if (bad.length) {
        console.error("  " + bad.length + " of " + files.length + " files are not served as built:");
        for (const b of bad.slice(0, 10)) console.error("    " + b);
        process.exit(1);
      }
      console.log("  all " + files.length + " built files served as built");
    });
  ' "$1" "$2"
}

# deploy <app dir> <dist dir> <vercel project> <production url> <deep path to check>
deploy() {
  local app="$1" dist="$2" project="$3" url="$4" deep="$5" dir out deployment code
  dir="$STAGE_ROOT/$project"
  stage "$app" "$dist" "$dir"
  echo "Deploying $dist to Vercel project $project..."
  out="$("${VERCEL[@]}" deploy "$dir" --prebuilt --yes "${TARGET[@]}" --project "$project" \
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
  check_files "$dist" "$url"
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
