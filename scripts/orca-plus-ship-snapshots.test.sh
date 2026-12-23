#!/usr/bin/env bash
# What the ship compares after the restart is what was there right before the quit (22.12: an automation that
# deleted itself during the 12-minute build ended a good ship as MISMATCH).
# Runs the real part from the backup to the end, cut out of orca-plus-ship.sh or the script given as $1, in a
# temp home; everything that would reach the installed app is replaced below.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
source_script="${1:-$here/orca-plus-ship.sh}"
# Why: from a git hook these point the fixture's git at the real repo.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT

{
  for name in step run repo_count automation_ids wait_ids list_ids ids_lost; do
    sed -n -e "/^$name() {.*}\$/p" -e "/^$name() {\$/,/^}\$/p" "$source_script"
  done
} >"$root/functions.sh"
sed -n '/^run backup_profile$/,$p' "$source_script" | sed 's|^run /System/.*|true|' >"$root/ship-part.sh"
grep -q '^step "quit Orca+' "$root/ship-part.sh"
grep -q '^automation_ids() {$' "$root/functions.sh"
! cat "$root/ship-part.sh" "$root/functions.sh" | grep -v '^ *#' | grep -qE '/Applications|/usr/local/bin' ||
  { echo "FAIL: the cut part names the installed app" >&2; exit 1; }

cat >"$root/prelude.sh" <<'EOF2'
set -euo pipefail
. "$case_dir/../functions.sh"
export HOME="$case_dir/home" ORCA_PLUS_SHIP_WAIT_OWNER=0
live="$case_dir/live"
repo="$case_dir/repo"
app="$case_dir/apps/Orca Plus.app"
profile="$case_dir/profile"
backup="$case_dir/backup"
new="$case_dir/dist/Orca Plus.app"
state_files=("$profile/key.json" "$profile/gone.json" "$profile/never.json")
restart_marker="$profile/restart.json"
dry=0 build=1 installed_whole=1 bundle_id=test.invalid build_path=$PATH review_said=""
signing_team=no-team version=1 ship_head=$(git -C "$repo" rev-parse HEAD)
verified_commit=$ship_head
orca_plus_cli() {
  [ ! -e "$live/cli-dead" ] || return 1
  case "$1 $2" in
    'repo list') echo "{\"result\":{\"repos\":$(cat "$live/repos")}}" ;;
    'automations list') echo "{\"result\":{\"automations\":$(cat "$live/automations")}}" ;;
    'pulse wait') echo "{\"result\":$(cat "$live/waits")}" ;;
  esac
}
osascript() { rm -f "$live/running"; }
app_running() { [ -e "$live/running" ]; }
launch_orca_plus() { rm -f "$live/cli-dead"; touch "$live/running"; (cd "$case_dir" && . ./at-swap); }
ditto() { cp -R "$1" "$2"; }
backup_profile() { :; }
verify_dist() { :; }
verify_copy() { :; }
drop_unused_backup() { :; }
write_restart_marker() { :; }
refuse_dropped_commits() { :; }
refuse_dropped_screen() { :; }
wait_runtime_ready() { :; }
claude_org_matches() { :; }
prune_backups() { :; }
mkdir -p "$backup"
. "$case_dir/../ship-part.sh"
EOF2

number=0
# Each check runs by itself in the background, in its own folder.
# check <name> <OK|MISMATCH> <text the log must have> <commands during the build> <commands at the swap>
check() {
  number=$((number + 1))
  run_check "$root/case-$number" "$@" >"$root/result-$number" 2>&1 &
}
run_check() {
  local case_dir="$1" log="$1/log" status=0 want=0
  shift
  [ "$2" = OK ] || want=1
  mkdir -p "$case_dir"/{live,profile,apps,home/.claude,home/.orca,repo/scripts} \
    "$case_dir/apps/Orca Plus.app/Contents/MacOS" "$case_dir/dist/Orca Plus.app/Contents/MacOS"
  echo '["r1","r2"]' >"$case_dir/live/repos"
  echo '[{"id":"auto-1"},{"id":"auto-2"}]' >"$case_dir/live/automations"
  echo '[{"id":"wait-1"},{"id":"wait-2"}]' >"$case_dir/live/waits"
  touch "$case_dir/live/running"
  echo one >"$case_dir/profile/key.json"
  echo one >"$case_dir/profile/gone.json"
  echo '{}' >"$case_dir/home/.claude/settings.json"
  echo one >"$case_dir/home/.orca/file"
  cp "$here/orca-plus-shared-config-snapshot.sh" "$case_dir/repo/scripts/"
  printf '#!/usr/bin/env bash\ntrue\n' >"$case_dir/repo/scripts/orca-plus-open-at-login.sh"
  printf '#!/usr/bin/env bash\nset -e\ncd "%s"\n%s\n' "$case_dir" "$4" >"$case_dir/repo/scripts/build-orca-plus-mac.sh"
  chmod +x "$case_dir"/repo/scripts/*.sh
  echo "$5" >"$case_dir/at-swap"
  git init -q "$case_dir/repo"
  git -C "$case_dir/repo" -c user.name=Test -c user.email=test@example.invalid commit -q --allow-empty -m fixture
  case_dir="$case_dir" bash "$root/prelude.sh" >"$log" 2>&1 || status=$?
  if [ "$status" = "$want" ] && grep -q "\] $2 — " "$log" && grep -qF "$3" "$log"; then
    echo "ok: $1"
  else
    echo "FAIL: $1 (exit $status)"
    sed 's/^/    /' "$log"
  fi
}

less_auto="echo '[{\"id\":\"auto-2\"}]' >live/automations"
less_wait="echo '[{\"id\":\"wait-2\"}]' >live/waits"

check "an automation removed during the build is not a loss" OK "profile intact" "$less_auto" ""
check "a wait removed during the build is not a loss" OK "profile intact" "$less_wait" ""
check "a repo added during the build is not a change" OK "profile intact" "echo '[1,2,3]' >live/repos" ""
check "a key saved again during the build is not a change" OK "profile intact" "echo two >profile/key.json" ""
check "a shared config edited during the build is not a change" OK "profile intact" "echo two >home/.orca/file" ""

check "a key removed during the build is not a loss but is named" OK "WARNING: gone.json was there" "rm profile/gone.json" ""

check "an automation gone at the swap is a loss" MISMATCH "automations lost: auto-1" "" "$less_auto"
check "a wait gone at the swap is a loss" MISMATCH "waits lost: wait-1" "" "$less_wait"
check "a repo gone at the swap is a loss" MISMATCH "repo count changed" "" "echo '[1]' >live/repos"
check "a key changed at the swap is a loss" MISMATCH "key.json: FAILED" "" "echo two >profile/key.json"
check "a key unreadable before the quit and gone at the swap is a loss" MISMATCH "gone.json: FAILED" \
  "chmod 000 profile/gone.json" "rm -f profile/gone.json"
check "a shared config changed at the swap is a loss" MISMATCH "snapshot: CHANGED" "" "echo two >home/.orca/file"
check "lists unreadable before the quit fall back to the ones from before the build" MISMATCH \
  "automations lost: auto-1" "touch live/cli-dead" "$less_auto"

wait
cat "$root"/result-*
[ "$(grep -h -c '^ok: ' "$root"/result-* | grep -c '^1$')" = "$number" ] || exit 1
echo "PASS: only what the swap itself lost is a loss"
