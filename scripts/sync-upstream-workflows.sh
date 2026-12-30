#!/usr/bin/env bash
# Turns off the GitHub workflows upstream brought with a sync: on the fork they only fail and mail
# the owner. Run once `custom` has moved, since GitHub lists a workflow from the default branch.
#
#   sync-upstream-workflows.sh [owner/repo]     default: the repo of the publish remote
#
# Always exits 0: a missed switch-off is a line in the log, never a failed sync. Bash 3.2 compatible.
set -uo pipefail

# Ours, by file: ids change when a workflow file is added again.
KEEP="
branch-check.yml
sync-verify.yml
server-bundle-guard.yml
oge-tests.yml
claude-keychain.yml
ci-branch-cache-sweep.yml
"

repo=${1:-$(git remote get-url "${SYNC_PUBLISH_REMOTE:-origin}" | sed -e 's#^.*github\.com[:/]##' -e 's#\.git$##')}

if ! active=$(gh api --paginate "repos/$repo/actions/workflows?per_page=100" \
  --jq '.workflows[] | select(.state == "active") | "\(.id) \(.path)"' 2>/dev/null); then
  echo "Проверки upstream не выключены: GitHub не дал список ($repo). Повтори: scripts/sync-upstream-workflows.sh"
  exit 0
fi

off=0
while read -r id path; do
  # Built-in workflows (Dependabot, Pages) live outside this folder and are not upstream's.
  case "$path" in .github/workflows/*) ;; *) continue ;; esac
  printf '%s' "$KEEP" | grep -qxF "${path##*/}" && continue
  if gh workflow disable "$id" -R "$repo" </dev/null >/dev/null 2>&1; then
    off=$((off + 1))
    echo "Выключена проверка upstream: ${path##*/}"
  else
    echo "Не выключилась проверка upstream: ${path##*/}"
  fi
done <<LIST
$active
LIST
echo "Проверки upstream: выключено $off"
exit 0
