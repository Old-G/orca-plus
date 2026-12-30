#!/usr/bin/env bash
# What the ship compares after the restart is what was there right before the quit (22.12: an automation that
# deleted itself during the 12-minute build ended a good ship as MISMATCH), and an answer that did not come is
# asked again, never called a loss (24.12: the Mac slept right after the launch).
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
  for name in step run read_answer repo_count automation_ids wait_ids list_ids ids_lost \
    selected_claude_org routed_claude_home cli_claude_status cli_claude_org claude_org_matches; do
    sed -n -e "/^$name() {.*}\$/p" -e "/^$name() {\$/,/^}\$/p" "$source_script"
  done
  sed -n '/^read_pause_s=/p' "$source_script"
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
dry=0 build=1 read_tries=5 installed_whole=1 bundle_id=test.invalid build_path=$PATH review_said=""
signing_team=no-team version=1 ship_head=$(git -C "$repo" rev-parse HEAD)
verified_commit=$ship_head
orca_plus_cli() {
  # On stderr: the ship sends the card's stdout to /dev/null.
  [ "$1 $2" != 'hq job' ] || { echo "card: $*" >&2; return 0; }
  [ ! -e "$live/cli-dead" ] || return 1
  # What the CLI answers while the Mac sleeps: JSON without a result.
  local nap
  for nap in "$live/asleep-$1"*; do
    if [ -e "$nap" ]; then rm "$nap"; echo '{"ok":false}'; return 0; fi
  done
  case "$1 $2" in
    'account list') echo "{\"result\":{\"claude\":{\"activeAccountIdsByRuntime\":{\"host\":\"a\"},\"accounts\":[{\"id\":\"a\",\"organizationUuid\":\"org-1\"}]}}}" ;;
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
write_restart_marker() { read_tries=0; } # as after a chat list that never came
refuse_dropped_commits() { :; }
refuse_dropped_screen() { :; }
wait_runtime_ready() { :; }
sleep() { :; }
prune_backups() { :; }
mkdir -p "$backup"
. "$case_dir/../ship-part.sh"
EOF2

number=0
# Each check runs by itself in the background, in its own folder.
# Only a MISMATCH may offer the owner a rollback.
# check <name> <OK|MISMATCH|NOT READ> <text the log must have> <commands during the build> <commands at the swap>
check() {
  number=$((number + 1))
  run_check "$root/case-$number" "$@" >"$root/result-$number" 2>&1 &
}
run_check() {
  local case_dir="$1" log="$1/log" status=0 want=0
  shift
  [ "$2" = OK ] || want=1
  mkdir -p "$case_dir"/{live,profile,apps,home/.claude,home/.orca,home/.local/bin,repo/scripts} \
    "$case_dir/apps/Orca Plus.app/Contents/MacOS" "$case_dir/dist/Orca Plus.app/Contents/MacOS"
  echo '["r1","r2"]' >"$case_dir/live/repos"
  echo '[{"id":"auto-1"},{"id":"auto-2"}]' >"$case_dir/live/automations"
  echo '[{"id":"wait-1"},{"id":"wait-2"}]' >"$case_dir/live/waits"
  echo '{"orgId":"org-1"}' >"$case_dir/live/signed-in"
  cat >"$case_dir/home/.local/bin/claude" <<EOF3
#!/usr/bin/env bash
cd "$case_dir/live"
[ -e org-2-then-silent ] || exec cat signed-in
echo x >>asked
[ "\$(wc -l <asked)" -gt 15 ] || echo '{"orgId":"org-2"}'
EOF3
  chmod +x "$case_dir/home/.local/bin/claude"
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
  local rollback=0
  ! grep -q '^card: .*Roll back' "$log" || rollback=1
  if [ "$status" = "$want" ] && grep -q "\] $2 — " "$log" && grep -qF "$3" "$log" &&
    [ "$rollback" = "$([ "$2" = MISMATCH ] && echo 1 || echo 0)" ]; then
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

asleep="touch live/asleep-{repo,automations,pulse,account}-{1,2}"
check "a Mac asleep after the launch does not end a good ship as a mismatch" OK "profile intact" "" "$asleep"
check "a read that fails once before the quit is asked again" OK "profile intact" "touch live/asleep-automations; $less_auto" ""
check "a loss on a Mac asleep after the launch is still a loss" MISMATCH "automations lost: auto-1" "" "$asleep; $less_auto"
check "a CLI that never answers is not a loss" "NOT READ" \
  "not checked: repo count, automations, waits, Claude account" "" "touch live/cli-dead"
check "a changed key beside a CLI that never answers is a loss" MISMATCH "key.json: FAILED" "" \
  "touch live/cli-dead; echo two >profile/key.json"
check "another Claude org is a loss" MISMATCH "org org-2" "" "echo '{\"orgId\":\"org-2\"}' >live/signed-in"
check "another Claude org is a loss though the CLI stops answering" MISMATCH "org org-2" "" "touch live/org-2-then-silent"
check "a Claude CLI that never answers is not a loss" "NOT READ" "not checked: Claude account" "" "echo >live/signed-in"
check "a Claude folder nobody signed in to is no loss" OK "is not signed in" "" "echo '{\"loggedIn\":false}' >live/signed-in"

# The shared-config check on its own: Orca+ rewriting its own hook entries is no change, anything else is.
own() { printf '{"type":"command","command":"/bin/sh \\"%s/.orca/agent-hooks/%s\\"","timeout":604800}' "$root/config" "$1"; }
printf '{"model":"a","hooks":{"UserPromptSubmit":[{"hooks":[{"type":"command","command":"mine"},%s]}],"PreToolUse":[{"matcher":"Bash|mcp__.*","hooks":[%s]}]}}\n' \
  "$(own claude-hook.sh)" "$(own outgoing-gate.sh)" >"$root/hooks.json"
# config_check <name> <OK|MISMATCH> <file under HOME> <jq filter or "broken"> [jq filter applied before the save]
config_check() {
  local home="$root/config" status=0 got=OK
  number=$((number + 1))
  rm -rf "$home" && mkdir -p "$home/.claude" "$home/.codex" && echo one >"$home/.codex/config.toml"
  mkdir -p "$home/.orca/agent-hooks" && echo true >"$home/.orca/agent-hooks/outgoing-gate.sh"
  jq "${5:-.}" "$root/hooks.json" >"$home/$3"
  HOME="$home" "$here/orca-plus-shared-config-snapshot.sh" save "$home/saved" >/dev/null
  if [ "$4" = broken ]; then echo '{' >"$home/$3"; else jq "$4" "$home/saved/files/$3" >"$home/$3"; fi
  HOME="$home" "${checker:-$here/orca-plus-shared-config-snapshot.sh}" check "$home/saved" >"$root/config.log" 2>&1 || status=$?
  [ "$status" = 0 ] || got=MISMATCH
  if [ "$got" = "$2" ]; then
    echo "ok: $1" >"$root/result-$number"
  else
    { echo "FAIL: $1"; sed 's/^/    /' "$root/config.log"; } >"$root/result-$number"
  fi
}
claude=.claude/settings.json
prompt='.hooks.UserPromptSubmit[0].hooks'
config_check "async added to an own hook" OK $claude "$prompt[1].async = true"
config_check "async taken off an own hook" OK $claude "del($prompt[1].async)" "$prompt[1].async = true"
config_check "a new own hook" OK $claude ".hooks.Stop = [{hooks: [$(own claude-hook.sh)]}]"
config_check "a new own Codex hook" OK .codex/hooks.json ".hooks.Stop = [{hooks: [$(own codex-hook.sh)]}]"
config_check "a foreign hook changed" MISMATCH $claude "$prompt[0].command = \"theirs\""
config_check "a foreign hook removed" MISMATCH $claude "del($prompt[0])"
config_check "a key outside hooks changed" MISMATCH $claude '.model = "b"'
config_check "a foreign tail on an own command" MISMATCH $claude "$prompt[1].command += \"; true\""
config_check "a fail-closed gate setting dropped" MISMATCH $claude 'del(.hooks.PreToolUse[0].hooks[0].onFailure)' \
  '.hooks.PreToolUse[0].hooks[0].onFailure = "block"'
gate='.hooks.PreToolUse[0]'
elsewhere="$gate.hooks[0].command |= sub(\"$root/config/\"; \"/Users/old/\")"
config_check "the gate widened to every tool" OK $claude "$gate.matcher = \"*\""
config_check "the gate split in two entries" OK $claude \
  ".hooks.PreToolUse = [$gate + {matcher: \"Bash\"}, $gate + {matcher: \"mcp__.*\"}]"
config_check "a missing gate put back" OK $claude \
  ".hooks.PreToolUse = [{matcher: \"Bash|mcp__.*\", hooks: [$(own outgoing-gate.sh)]}]" 'del(.hooks.PreToolUse)'
config_check "a gate that gave up early repaired" OK $claude "$gate.hooks[0].timeout = 604800" \
  "$gate.hooks[0].timeout = 60"
config_check "the gate no longer asked about commands" MISMATCH $claude "$gate.matcher = \"mcp__.*\""
config_check "the gate no longer asked about connectors" MISMATCH $claude "$gate.matcher = \"Bash\""
config_check "the gate asked about one tool" MISMATCH $claude "$gate.matcher = \"Read\""
config_check "the gate made async" MISMATCH $claude "$gate.hooks[0].async = true"
config_check "the gate given a condition" MISMATCH $claude "$gate.hooks[0].if = \"Bash(git *)\""
config_check "the gate given up on early" MISMATCH $claude "$gate.hooks[0].timeout = 60"
config_check "the gate moved to another event" MISMATCH $claude \
  '.hooks.PostToolUse = .hooks.PreToolUse | del(.hooks.PreToolUse)'
config_check "the gate run from another folder" MISMATCH $claude \
  "$elsewhere"
config_check "a gate path from another home folder repaired" OK $claude \
  "$gate.hooks[0].command |= sub(\"/Users/old/\"; \"$root/config/\")" "$elsewhere"
config_check "a gate path from another home folder left as it was" MISMATCH $claude "$prompt[1].async = true" "$elsewhere"
config_check "fail closed moved from the gate to another own hook" MISMATCH $claude \
  "del($gate.hooks[0].onFailure) | $prompt[1].onFailure = \"block\"" "$gate.hooks[0].onFailure = \"block\""
config_check "fail closed left on half of the gate" MISMATCH $claude \
  ".hooks.PreToolUse = [($gate + {matcher: \"Bash\"} | del(.hooks[0].onFailure)), $gate + {matcher: \"mcp__.*\"}]" \
  "$gate.hooks[0].onFailure = \"block\""
config_check "the gate gone, the status hook left" MISMATCH $claude 'del(.hooks.PreToolUse)'
config_check "no own hook left" MISMATCH $claude "del($prompt[1], .hooks.PreToolUse)"
# The approval scripts: a new version writes them anew, and nobody else may.
bun=$here/../node_modules/.bin/bun
[ -x "$bun" ] || bun=$(command -v bun)
# script_check <name> <OK|MISMATCH> <script> <command run on it after the version's own text is written>
script_check() {
  local home="$root/config" status=0 got=OK
  number=$((number + 1))
  rm -rf "$home" && mkdir -p "$home/.orca/agent-hooks" "$home/.claude" "$home/.codex"
  local file="$home/.orca/agent-hooks/$3"
  printf '#!/bin/sh\n# written by the version before\n' >"$file"
  HOME="$home" "$here/orca-plus-shared-config-snapshot.sh" save "$home/saved" >/dev/null
  "$bun" --no-install "$here/orca-plus-own-hook-scripts.ts" "$3" >"$file"
  (file="$file"; eval "$4")
  HOME="$home" "${checker:-$here/orca-plus-shared-config-snapshot.sh}" check "$home/saved" >"$root/config.log" 2>&1 || status=$?
  [ "$status" = 0 ] || got=MISMATCH
  if [ "$got" = "$2" ]; then
    echo "ok: $1" >"$root/result-$number"
  else
    { echo "FAIL: $1"; sed 's/^/    /' "$root/config.log"; } >"$root/result-$number"
  fi
}
script_check "the gate script rewritten by the new version" OK outgoing-gate.sh true
script_check "the sent script rewritten by the new version" OK outgoing-sent.sh true
script_check "the gate script rewritten with a foreign line" MISMATCH outgoing-gate.sh 'echo "# mine" >>"$file"'
script_check "the gate script that lets everything by" MISMATCH outgoing-gate.sh 'sed -i.bak "s/|| pass/; pass/" "$file"; rm "$file.bak"'
script_check "the gate script changed by hand, the version the same" MISMATCH outgoing-gate.sh \
  'printf "#!/bin/sh\nexit 0\n" >"$file"'
script_check "the gate script gone" MISMATCH outgoing-gate.sh 'rm "$file"'
script_check "the gate script turned into a link" MISMATCH outgoing-gate.sh 'mv "$file" "$file.real"; ln -s "$file.real" "$file"'
script_check "an unknown approval script" MISMATCH outgoing-gate.sh 'cp "$file" "${file%gate.sh}other.sh"'
config_check "not JSON after the launch" MISMATCH $claude broken
mkdir -p "$root/bare/scripts" && cp "$here/orca-plus-shared-config-snapshot.sh" "$root/bare/scripts/"
checker="$root/bare/scripts/orca-plus-shared-config-snapshot.sh"
config_check "nothing to compare with is a mismatch" MISMATCH $claude "$prompt[1].async = true"
script_check "no text of this version to compare with" MISMATCH outgoing-gate.sh true
unset checker
number=$((number + 1))
echo 'process.exit(1)' >"$root/bare/scripts/orca-plus-shared-hooks-compare.ts"
if HOME="$root/config" "$root/bare/scripts/orca-plus-shared-config-snapshot.sh" save "$root/bare/saved" >"$root/bare/log" 2>&1 &&
  grep -q 'does not start' "$root/bare/log"; then
  echo "ok: a comparison that does not start warns and still saves" >"$root/result-$number"
else
  echo "FAIL: a comparison that does not start warns and still saves" >"$root/result-$number"
fi

wait
cat "$root"/result-*
[ "$(grep -h -c '^ok: ' "$root"/result-* | grep -c '^1$')" = "$number" ] || exit 1
echo "PASS: only what the swap itself lost is a loss"
