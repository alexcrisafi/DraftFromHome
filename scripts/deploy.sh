#!/usr/bin/env bash
# Deploys a commit of DraftFromHome to Cloudflare. Run by Alex only, never by
# the main session when Alex asks for it (CLAUDE.md).
# Usage: scripts/deploy.sh [--yes] [commit]  (default: HEAD). --yes answers
# «s» to the migration and announcement questions.
#
# Steps: build the commit in a clean worktree, apply pending D1 migrations
# (after a confirmation), deploy the Worker, check /api/health, announce the
# new tasks in the Discord updates channel (after a confirmation), clean up.
set -euo pipefail

YES=0
if [ "${1:-}" = "--yes" ]; then
  YES=1
  shift
fi

# A yes/no question; --yes answers «s».
confirm() {
  if [ "$YES" = 1 ]; then
    echo "$1 s (--yes)"
    return 0
  fi
  read -r -p "$1 [s/N] " answer
  [ "$answer" = "s" ] || [ "$answer" = "S" ]
}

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
  if confirm "Applico le migrazioni sopra?"; then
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

# Announcement in the dedicated Discord channel, with the titles of the
# tasks since the last deploy (local tag `deployed`). The webhook URL lives
# only on this Mac, outside the repo, and is never printed.
WEBHOOK_FILE="$HOME/.config/draftfromhome/updates-webhook"
PREVIOUS="$(git -C "$REPO" rev-parse --verify --quiet deployed || true)"
git -C "$REPO" tag -f deployed "$COMMIT" >/dev/null
if [ ! -s "$WEBHOOK_FILE" ]; then
  echo "Nessun webhook in $WEBHOOK_FILE: niente annuncio."
  exit 0
fi
RANGE="$COMMIT"
[ -n "$PREVIOUS" ] && RANGE="$PREVIOUS..$COMMIT"
CHANGES="$(git -C "$REPO" log --reverse --pretty=%s "$RANGE" | python3 -c '
import re, sys
subjects = [line.rstrip("\n") for line in sys.stdin]
reverted = {m.group(1) for s in subjects if (m := re.match(r"^Revert \"(.*)\"$", s))}
seen = []
for s in subjects:
    if s in reverted or not re.match(r"^M\d+-T\d+: ", s):
        continue
    title = re.sub(r"^M\d+-T\d+: ", "", s)
    if re.match(r"^test\b", title):
        continue  # test-only commits are not news for the players
    title = title[:1].upper() + title[1:]
    title = re.sub(r"\s*\(parte [^)]*\)$", "", title)
    if title not in seen:
        seen.append(title)
print("\n".join("• " + t for t in seen))
')"
if [ -z "$CHANGES" ]; then
  echo "Nessuna novità da annunciare."
  exit 0
fi
MESSAGE="$(printf '**Nuova versione di DraftFromHome**\n%s' "$CHANGES")"
echo "==> Annuncio su Discord:"
echo "$MESSAGE"
if confirm "Lo pubblico?"; then
  # No mentions ever: allowed_mentions is explicit (design, Regole).
  payload="$(MESSAGE="$MESSAGE" python3 -c '
import json, os
print(json.dumps({"content": os.environ["MESSAGE"][:2000], "allowed_mentions": {"parse": []}}))
')"
  curl -fsS -o /dev/null -H "Content-Type: application/json" \
    -d "$payload" "$(head -n 1 "$WEBHOOK_FILE" | tr -d '[:space:]')" &&
    echo "Annuncio pubblicato." || echo "Annuncio non riuscito."
fi
