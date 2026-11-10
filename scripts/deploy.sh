#!/usr/bin/env bash
# Deploys a commit of DraftFromHome to Cloudflare. Run by Alex only, never by
# the agents (CLAUDE.md). Usage: scripts/deploy.sh [commit]  (default: HEAD)
#
# Steps: build the commit in a clean worktree, apply pending D1 migrations
# (after a confirmation), deploy the Worker, check /api/health, clean up.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
COMMIT="$(git -C "$REPO" rev-parse --short "${1:-HEAD}")"
WORKTREE="$(mktemp -d /tmp/dfh-deploy.XXXXXX)"
HEALTH_URL="https://draftfromhome.drafters.workers.dev/api/health"

cleanup() {
  git -C "$REPO" worktree remove --force "$WORKTREE" 2>/dev/null || true
  git -C "$REPO" worktree prune
}
trap cleanup EXIT

if [ -n "$(git -C "$REPO" status --porcelain)" ]; then
  echo "Nota: ci sono modifiche non committate; si fa il deploy solo di $COMMIT."
fi

echo "==> Deploy di $COMMIT"
git -C "$REPO" worktree add --detach "$WORKTREE" "$COMMIT" >/dev/null
cd "$WORKTREE"
npm ci --no-audit --no-fund
npm run build

echo "==> Migrazioni D1 in attesa"
cd "$WORKTREE/apps/worker"
pending="$(npx wrangler d1 migrations list DB --remote 2>&1)"
echo "$pending"
if echo "$pending" | grep -q "No migrations to apply"; then
  echo "Nessuna migrazione da applicare."
else
  read -r -p "Applico le migrazioni sopra? [s/N] " answer
  if [ "$answer" = "s" ] || [ "$answer" = "S" ]; then
    npx wrangler d1 migrations apply DB --remote
  else
    echo "Deploy annullato: prima servono le migrazioni."
    exit 1
  fi
fi

echo "==> Deploy del Worker"
cd "$WORKTREE/apps/web"
npx wrangler deploy

echo "==> Controllo"
sleep 3
curl -fsS "$HEALTH_URL" && echo
echo "Fatto: $COMMIT è online."
