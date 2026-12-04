#!/usr/bin/env bash
# Tells a deploy whether the running bot can be left alone.
#   bash scripts/can-skip-restart.sh <commit the bot was started from> [new commit]
#
# Exit 0 = only documentation, tests or CI files changed: no restart needed.
# Any other exit code = restart (also on any doubt: unknown commit, git error, same commit again).

set -euo pipefail

PREVIOUS="${1:-}"
NEW="${2:-HEAD}"

restart() {
  echo "restart: $1"
  exit 1
}

[ -n "$PREVIOUS" ] || restart "no record of the commit the bot was started from"
git cat-file -e "${PREVIOUS}^{commit}" 2>/dev/null || restart "unknown commit ${PREVIOUS}"

# --no-renames: a file moved out of the code must still show its old path.
CHANGED="$(git diff --name-only --no-renames "$PREVIOUS" "$NEW")" || restart "git diff failed"

# A deploy run again by hand on the same commit is how one asks for a restart.
[ -n "$CHANGED" ] || restart "same commit deployed again"

while IFS= read -r file; do
  case "$file" in
    *.md | docs/* | wwebjs-bot/docs/* | wwebjs-bot/src/__tests__/* | .github/*) ;;
    *) restart "${file} changed" ;;
  esac
done <<<"$CHANGED"

echo "skip: only documentation, tests or CI files changed"
