#!/usr/bin/env bash
# Ships a verified build into the installed Orca+ without losing the profile.
#
#   scripts/orca-plus-ship.sh --dry-run   print the steps, touch nothing
#   scripts/orca-plus-ship.sh             back up → build → stage → quit Orca+ → swap app → launch → verify
#   scripts/orca-plus-ship.sh --no-build  ship the existing dist/mac-*/Orca Plus.app
#   scripts/orca-plus-ship.sh --accept-findings  ship although Codex found P0/P1 (the owner said so)
#   node scripts/verify-orca-plus-mac.mjs <full commit>  verify dist only, without shipping
#   scripts/orca-plus-ship.sh --drop-shipped     ship although HEAD lacks commits of the installed build
#
# Before shipping Codex reviews the commits nobody reviewed yet (hq-commit-review's review.py,
# rules in REVIEW.md); a new P0/P1 on changed lines stops the ship, a review that cannot run does not.
#
# Runs itself under nohup once it quits Orca+, so it survives being started from an Orca+
# terminal. Log: $TMPDIR/orca-plus-ship.log (previous run: .log.1). Backup: ~/orca-plus-backup-<date>-<time>
# (a ship keeps one older backup while it runs; a verified ship keeps only its own). The only rollback copy:
# never copy the profile elsewhere; scripts/orca-plus-rollback-copies.mjs removes older ones, hourly too.
set -euo pipefail

dry=0
build=1
detached=0
accept_findings=0
drop_shipped=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry=1 ;;
    --no-build) build=0 ;;
    --detached) detached=1 ;;
    --accept-findings) accept_findings=1 ;;
    --drop-shipped) drop_shipped=1 ;;
    *) echo "orca-plus-ship: unknown option $arg" >&2; exit 2 ;;
  esac
done

# All worktrees install the same app. Hold the same open file across nohup/setsid
# through the final ancestry check, swap and installed-commit write. Never unlink it.
if [ "$dry" = 0 ]; then
  ship_lock="$HOME/.orca-plus-ship.lock"
  if [ "$detached" = 0 ] || ! python3 -c 'import os, sys; sys.exit(not os.path.samefile(9, sys.argv[1]))' "$ship_lock" 2>/dev/null; then
    exec 9>>"$ship_lock"
  fi
  if ! /usr/bin/lockf -t 0 9; then
    echo "orca-plus-ship: cannot acquire the install lock. Check for another ship before retrying." >&2
    exit 5
  fi
fi

repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
# C5: the commit this ship builds; a chat committing while the build runs must not count as shipped.
ship_head=$(git -C "$repo" rev-parse HEAD)
build_path="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"
if [ "${ORCA_BUILD_COMMIT-$ship_head}" != "$ship_head" ]; then
  echo "orca-plus-ship: ORCA_BUILD_COMMIT must equal the full HEAD" >&2
  exit 1
fi
app="/Applications/Orca Plus.app"
bundle_id=com.oldg.orca-plus
profile="$HOME/Library/Application Support/orca-plus"
backup="$HOME/orca-plus-backup-$(date +%Y%m%d-%H%M%S)"
log="${TMPDIR:-/tmp}/orca-plus-ship.log"
# Why optional: the reviewer lives outside this repo; without it a ship goes as it always did.
reviewer="${ORCA_PLUS_SHIP_REVIEWER:-$HOME/.claude/skills/hq-commit-review/review.py}"
review_said=""
# Why: after the restart Orca+ tells the chat that ran this ship to check it (ship-restart-notice).
restart_marker="$profile/orca-plus-ship-restart.json"
# Why: these must survive a reinstall byte for byte; orca-devices.json changes legitimately (lastSeenAt).
state_files=(
  "$profile/orca-e2ee-keypair.json"
  "$profile/slack/credential.enc"
  "$profile/slack/credential.json"
  "$HOME/.orca/clickup-credential.enc"
  # A9: the router's OpenRouter key (T0). Orca+ starts without the shell's env, so this is its only key.
  "$profile/hq-router.env"
)
# A9: a restart kills every chat's ScheduleWakeup, Monitor and background command, and the turn in
# flight. Chats mid-turn, and open chats active within this many minutes, get a message after the
# restart to re-arm (ship-restart-notice). 60: a ScheduleWakeup is at most an hour away; a background
# command's default limit is half an hour. 0 = only the chats mid-turn.
wake_window_min="${ORCA_PLUS_SHIP_WAKE_WINDOW_MIN:-60}"
case "$wake_window_min" in
  '' | *[!0-9]*) echo "orca-plus-ship: ORCA_PLUS_SHIP_WAKE_WINDOW_MIN must be whole minutes, got $wake_window_min" >&2; exit 2 ;;
esac

# C5: what this build carries that the last ship did not (git config orca.shipped = the last verified
# ship's commit, written below). Printed so a ship started for one change shows the others' commits
# leaving with it; information only, it never stops the ship. Same list as `orca hq merge-slot`.
shipped_commits() {
  local since
  since=$(git -C "$repo" config --get orca.shipped 2>/dev/null) || since=""
  if [ -z "$since" ]; then
    step "commits in this build: last shipped commit unknown (first ship after C5)"
  elif ! git -C "$repo" rev-parse --verify --quiet "$since^{commit}" >/dev/null; then
    step "commits in this build: last shipped commit $since is not in this repo"
  else
    local n
    n=$(git -C "$repo" rev-list --count "$since..$ship_head")
    step "commits in this build, not in the last ship ($since): $n — if they are not all yours, check the owner knows"
    # Why the braces: under pipefail a `head` that quits early makes git die of SIGPIPE and would end the ship.
    { git -C "$repo" log --reverse --format='    %h %an — %s' "$since..$ship_head" | head -30; } || true
  fi
}

step() { echo "[$(date +%T)] $*"; }
verify_dist() {
  local result
  result=$(PATH="$build_path" node "$repo/scripts/verify-orca-plus-mac.mjs" "$ship_head") || return 1
  read -r verified_commit version fingerprint signing_team new <<<"$result"
  if [ "$verified_commit" != "$ship_head" ] || [ -z "$fingerprint" ] || [ ! -d "$new" ]; then
    step "invalid verification result — abort"
    return 1
  fi
  if [ "${ORCA_PLUS_SHIP_FINGERPRINT:-$fingerprint}" != "$fingerprint" ]; then
    step "dist changed while detaching — abort"
    return 1
  fi
  step "verified Orca+ $version at $verified_commit"
}
verify_copy() {
  local result
  result=$(PATH="$build_path" node "$repo/scripts/verify-orca-plus-mac.mjs" "$ship_head" "$1" "$fingerprint") || return 1
  if [ "$result" != "$verified_commit $version $fingerprint $signing_team $1" ]; then
    step "invalid verification result for $1"
    return 1
  fi
}
# Why: `open` hands this shell's env to Orca+; started from an agent chat that env names the chat's
# Claude subscription dir, and Orca+ then treated it as the base login and overwrote that sign-in.
# By path, not -b: LaunchServices picks the highest version, often the dist/ copy just built.
launch_orca_plus() {
  # Keep the installed client reopenable by the owner without activating it during a background update.
  local -a launch=(open)
  if [ "${ORCA_BACKGROUND_LAUNCH:-}" = 1 ]; then
    launch+=(-g -j --env ORCA_PLUS_SHIP_HIDE_ONCE=1)
  fi
  env $(env | sed -nE 's/^((ORCA|CLAUDE|ANTHROPIC)_[A-Z0-9_]*|CODEX_HOME)=.*/-u \1/p') \
    "${launch[@]}" "$app"
}
run() { if [ "$dry" = 1 ]; then echo "  would run: $*"; else "$@"; fi; }
# Why: anchored — the terminal daemon outlives the app by design and carries this path in its
# --spawner-exec-path argument, so a plain substring match waits on it forever. `-a`: pgrep skips
# its own ancestors, and Orca+ is one whenever the ship starts from an Orca+ session. Any copy
# counts: Orca+ is often running from dist/, and the quit reaches it by bundle id.
app_running() { pgrep -a -f "^($app|$repo/dist/mac[^/]*/Orca Plus\.app)/Contents/MacOS/Orca Plus( |\$)" >/dev/null; }
# Why: the CLI asks the running app — since upstream moved profiles to SQLite, orca-data.json is
# only a compatibility export refreshed on clean quit, so reading it would compare stale copies.
orca_plus_cli() { env -u ORCA_USER_DATA_PATH -u ORCA_PLUS_USER_DATA_PATH /usr/local/bin/orca-plus "$@"; }
repo_count() {
  orca_plus_cli repo list --json | python3 -c "import json,sys;print(len(json.load(sys.stdin)['result']['repos']))"
}
# A9: automations and waits (the owner's notes, the chats' alarms in Pulse) live in the profile; a ship
# must lose none. By id, one per line, sorted: a wait resolved or an automation added while the ship
# waits for the owner is no loss, an id gone from the list is.
automation_ids() {
  orca_plus_cli automations list --json | python3 -c "
import json, sys
r = json.load(sys.stdin)['result']
print('\n'.join(sorted(a['id'] for a in (r if isinstance(r, list) else r.get('automations', [])))))"
}
wait_ids() {
  orca_plus_cli pulse wait list --status all --json | python3 -c "
import json, sys
print('\n'.join(sorted(w['id'] for w in json.load(sys.stdin)['result'])))"
}
list_ids() { if [ "$1" = automations ]; then automation_ids; else wait_ids; fi; }
# Lines of the saved list ($1) missing from stdin; empty = nothing lost.
ids_lost() { LC_ALL=C comm -23 "$1" -; }
# A9: the chats whose turn or alarms the restart cuts off, one session id per line (see wake_window_min).
# Why a warning and not a stop: without the list the ship still goes, the chats are only not told.
chats_to_wake() {
  { orca_plus_cli hq sessions --json 2>/dev/null | WINDOW_MIN="$wake_window_min" python3 -c "
import json, os, sys, time
window_ms = int(os.environ['WINDOW_MIN']) * 60_000
now = time.time() * 1000
r = json.load(sys.stdin).get('result') or []
for s in r if isinstance(r, list) else r.get('sessions') or []:
    if s.get('state') == 'closed' or not s.get('tabOpen'):
        continue
    if s.get('sessionId') and (s.get('midTurn') or s.get('state') == 'working'
                               or now - (s.get('lastActivityAt') or 0) <= window_ms):
        settled = s.get('state') == 'done' and s.get('midTurn') is False
        print(s['sessionId'], (s.get('lastActivityAt') or 0) if settled else 0)"; } || echo "WARNING: the open chats were not read — none will be told to re-arm" >&2
}
# Why: the selection survives a restart but the CLI login may not (plan 10.4); a mismatch means new
# chats run under another org and lose its connectors. Empty output = nothing selected, skip.
selected_claude_org() {
  orca_plus_cli account list --json | python3 -c "
import json, sys
c = json.load(sys.stdin)['result']['claude']
active = c['activeAccountIdsByRuntime'].get('host')
print(next((a.get('organizationUuid') or '' for a in c['accounts'] if a['id'] == active), ''))"
}
# Why the pointer: launches run in the selected account's own folder (upstream per-account
# CLAUDE_CONFIG_DIR); empty means System default, i.e. ~/.claude.
routed_claude_home() {
  local pointer="$profile/claude-profiles/selected-host"
  [ -f "$pointer" ] && cat "$pointer" || true
}
cli_claude_status() {
  local home
  home=$(routed_claude_home)
  if [ -n "$home" ]; then
    CLAUDE_CONFIG_DIR="$home" "$HOME/.local/bin/claude" auth status --json 2>/dev/null
  else
    env -u CLAUDE_CONFIG_DIR "$HOME/.local/bin/claude" auth status --json 2>/dev/null
  fi
}
cli_claude_org() {
  cli_claude_status | python3 -c "import json,sys;print(json.load(sys.stdin).get('orgId') or '')" 2>/dev/null || true
}
claude_org_matches() {
  local want got
  want=$(selected_claude_org) || return 1
  [ -z "$want" ] && return 0
  # Why: the router writes its pointer once the login shell's env arrives after startup.
  for _ in $(seq 1 15); do
    got=$(cli_claude_org)
    [ "$got" = "$want" ] && return 0
    sleep 2
  done
  # Why not a failure: a folder nobody signed in to yet asks for a login, it never runs another org.
  if [ -z "$got" ]; then
    echo "WARNING: the selected Claude account's folder $(routed_claude_home) is not signed in — sign in once (Settings → Accounts)"
    return 0
  fi
  echo "claude CLI org $got (folder: $(routed_claude_home || true)) != selected account org $want"
  return 1
}
# Why: 45 minutes — a launch sits on the macOS Keychain window until the owner answers it (24.10: 33 min);
# the log says so once, so a stalled ship reads as «answer the window», not as a broken app.
wait_runtime_ready() {
  local told=0
  for _ in $(seq 1 1350); do
    orca_plus_cli status --json 2>/dev/null | grep -q '"state": "ready"' && return 0
    if [ "$told" = 0 ] && pgrep -x SecurityAgent >/dev/null; then
      step "waiting for the Keychain window — answer «Always Allow» so the next ship does not ask"
      told=1
    fi
    sleep 2
  done
  return 1
}
# Why the profile check: a chat of another Orca (DEV) has an id the installed one does not know.
# A9: the marker also carries the chats to wake, so a ship from a plain terminal writes one too.
# A DEV chat's own id is dropped, but the installed app's chats are still listed: they lose alarms all the same.
write_restart_marker() {
  local chats session="${ORCA_AGENT_SESSION_ID:-}" sha
  [ "${ORCA_USER_DATA_PATH:-$profile}" = "$profile" ] || session=""
  chats=$(chats_to_wake)
  step "chats to wake after the restart: $(printf '%s' "$chats" | grep -c . || true)"
  [ "$dry" = 1 ] && { printf '%s\n' "$chats" | sed '/^$/d; s/^/  would wake: /'; return 0; }
  [ -n "$session" ] || [ -n "$chats" ] || return 0
  # Why each step checked: called in an `||` list, errexit is off here, and a half-written marker
  # (no sha, empty file) is one the app throws away without a word.
  sha=$(git -C "$repo" rev-parse --short "$verified_commit") && [ -n "$sha" ] || return 1
  SESSION="$session" CHATS="$chats" SHA="$sha" python3 -c "
import datetime, json, os
rows = [line.split() for line in os.environ['CHATS'].splitlines() if line.strip()]
print(json.dumps({'agentSessionId': os.environ['SESSION'] or None, 'sha': os.environ['SHA'],
  'chats': [chat for chat, _ in rows],
  'settled': {chat: int(at) for chat, at in rows if at.isdigit() and int(at) > 0},
  'writtenAt': datetime.datetime.now(datetime.timezone.utc).isoformat()}))" >"$restart_marker.tmp" || return 1
  mv "$restart_marker.tmp" "$restart_marker"
}
# Why: each backup is a full profile plus the old app (~13 GB); unpruned, 40 of them ate 57 GB.
# Pruning only after a verified ship let failed ships pile up, so the start prunes too.
# Custom build (rollback-copies): one copy per machine, hand-made ~/.orca-*rollback* ones included (owner 21.12);
# with a path it keeps that copy, without one the newest. Not fatal: a ship with a full disk fails at the backup.
prune_backups() {
  local args=(--in-ship)
  [ "$dry" = 0 ] && args+=(--apply)
  [ -n "${1:-}" ] && args+=(--keep "$1")
  PATH="$build_path" node "$repo/scripts/orca-plus-rollback-copies.mjs" "${args[@]}" 2>&1 | sed 's/^/  /' ||
    step "WARNING: could not prune the rollback copies — see above"
}
# Why: a ship that stops before the swap changed nothing, so its backup only takes space.
drop_unused_backup() { [ -e "$backup/Orca Plus.app.old" ] || rm -rf "${backup:?}"; }
# Why: a P0/P1 the evening review found came after the build was already in use (31.10, twice). Exit 3
# from the reviewer stops the ship; any other failure (no Codex, limit, timeout) lets it go.
review_before_build() {
  local out rc=0 args=(ship --repo "$repo")
  [ "$accept_findings" = 1 ] && args+=(--accept-findings)
  if [ ! -f "$reviewer" ]; then
    review_said="review skipped: no reviewer at $reviewer"
    step "$review_said"
    return 0
  fi
  step "Codex review of the unreviewed commits (up to 15 minutes)"
  out=$(env $(env | sed -nE 's/^((ORCA|CLAUDE)[A-Z0-9_]*)=.*/-u \1/p') python3 -I "$reviewer" "${args[@]}" 2>&1) || rc=$?
  printf '%s\n' "$out" | sed 's/^/  /'
  # Why `|| true`: a stop or a crash prints no «review» line, and under pipefail grep's 1 would end the ship.
  review_said=$(printf '%s\n' "$out" | grep -E '^review' | tail -1 | cut -c1-160 || true)
  [ "$rc" = 3 ] || { [ "$rc" = 0 ] || review_said="review skipped: the reviewer failed (exit $rc)"; return 0; }
  local report stopped
  report=$(printf '%s\n' "$out" | sed -n 's/^report: //p' | tail -1)
  stopped=$(printf '%s\n' "$out" | grep -c '^ship stopped: \[P' || true)
  step "STOPPED — Codex found P0/P1 in the commits to ship; nothing changed. Fix and ship again, or --accept-findings on the owner's word"
  orca_plus_cli hq job --job ship \
    --found "ship stopped before the build ($(git -C "$repo" rev-parse --short "$ship_head")): Codex found ${stopped:-?} P0/P1 on changed lines — fix and ship again, or ship with --accept-findings on the owner's word" \
    ${report:+--link "$report"} >/dev/null || true
  return 1
}

# Reject stale dist before launching the client, reviewing, or touching backups.
new="$repo/dist/mac-*/Orca Plus.app"
if [ "$dry" = 0 ] && [ "$build" = 0 ]; then
  verify_dist
fi

# Why (19.12): a ship from custom replaced the morning build from board-active and silently dropped
# its 147 commits, the Headquarters tab among them. The installed bundle's commit is the base; a
# HEAD that does not contain it would take those commits away, so the ship stops before anything runs
# (also before detaching, so the caller sees it). Merge the shipped branch in, or pass
# --drop-shipped on the owner's word.
# The installed bundle's own commit, as verify-orca-plus-mac.mjs reads it; empty when it has none.
installed_bundle_commit() {
  python3 -c 'import json, re, sys
try:
    commit = json.load(open(sys.argv[1])).get("commit") or ""
except Exception:
    commit = ""
print(commit if re.fullmatch(r"[0-9a-f]{40}", commit) else "")' "$app/Contents/Resources/orca-local-build.json" 2>/dev/null || true
}

refuse_dropped_commits() {
  local since n
  # Why (Codex 20.12 P1): git config goes stale when an older ship script installs from another worktree;
  # orca.installed / orca.shipped stand in only for a bundle that carries no commit.
  since=$(installed_bundle_commit)
  [ -n "$since" ] ||
    since=$(git -C "$repo" config --get orca.installed 2>/dev/null) ||
    since=$(git -C "$repo" config --get orca.shipped 2>/dev/null) || since=""
  if [ -z "$since" ]; then
    [ -e "$app" ] || return 0
    [ "$drop_shipped" = 1 ] && return 0
    step "STOPPED — Orca+ is installed but this repo has no record of its commit (orca.installed / orca.shipped), so dropped commits cannot be ruled out. --drop-shipped on the owner's word"
    [ "$dry" = 1 ] && return 0
    return 1
  fi
  if ! git -C "$repo" rev-parse --verify --quiet "$since^{commit}" >/dev/null; then
    if [ "$drop_shipped" = 1 ]; then
      step "WARNING — installed build's commit $since is not in this repo; --drop-shipped given"
      return 0
    fi
    step "STOPPED — installed build's commit $since is not in this repo, so dropped commits cannot be ruled out. git fetch, or --drop-shipped on the owner's word"
    [ "$dry" = 1 ] && return 0
    return 1
  fi
  git -C "$repo" merge-base --is-ancestor "$since" "$ship_head" && return 0
  n=$(git -C "$repo" rev-list --count "$ship_head..$since")
  local branches
  branches=$(git -C "$repo" branch --format='%(refname:short)' --contains "$since" 2>/dev/null | head -5 | tr '\n' ' ')
  if [ "$drop_shipped" = 1 ]; then
    step "WARNING — this build drops $n commits of the installed build ($since${branches:+; on $branches}); --drop-shipped given"
    return 0
  fi
  step "STOPPED — the installed build ($since${branches:+, on $branches}) has $n commits this HEAD ($(git -C "$repo" rev-parse --short "$ship_head")) lacks; shipping would remove them. Merge that branch in first, or --drop-shipped on the owner's word"
  { git -C "$repo" log --format='    %h %an — %s' "$ship_head..$since" | head -30; } || true
  [ "$dry" = 1 ] && return 0
  orca_plus_cli hq job --job ship \
    --found "ship stopped ($(git -C "$repo" rev-parse --short "$ship_head")): the installed build ${since:0:11} has $n commits this HEAD lacks — merge its branch in, or --drop-shipped on the owner's word" >/dev/null || true
  return 1
}
# Custom build (orca-plus-screen): a screen change shipped without a restart lives in the profile and is
# ignored by a new main, so a HEAD without its commit would quietly take it off the owner's screen.
refuse_dropped_screen() {
  local screen
  screen=$(python3 -c 'import json, re, sys
try:
    pointer = json.load(open(sys.argv[1]))
    commit = pointer["rendererCommit"] if pointer["mainCommit"] == sys.argv[2] else ""
except FileNotFoundError:
    commit = ""
print(commit if re.fullmatch(r"([0-9a-f]{40})?", commit) else "unreadable")' \
    "$profile/renderer-overlay/current.json" "$(installed_bundle_commit)" 2>/dev/null) || screen=unreadable
  [ -n "$screen" ] || return 0
  git -C "$repo" merge-base --is-ancestor "$screen" "$ship_head" 2>/dev/null && return 0
  if [ "$drop_shipped" = 1 ]; then
    step "WARNING — this build drops the screen change $screen; --drop-shipped given"
    return 0
  fi
  step "STOPPED — Orca+ shows the screen change $screen, which this HEAD lacks. Merge it first, or --drop-shipped on the owner's word"
  [ "$dry" = 1 ]
}
# Why: detached, the caller already passed this check; exit 4 = stopped for dropped commits.
if [ "$detached" = 0 ] && ! { refuse_dropped_commits && refuse_dropped_screen; }; then
  exit 4
fi

# Why: quitting Orca+ kills the terminal that started us; re-exec detached before that point.
# The flag is an argument, not an env var: `open` hands our env to the relaunched Orca+, so an
# exported marker made every later ship from an Orca+ session think it was already detached.
if [ "$dry" = 0 ] && [ "$detached" = 0 ]; then
  # Why: keep the previous run's log — a ship that died without a verdict leaves no other trace.
  [ -f "$log" ] && mv "$log" "$log.1"
  # Why: from an Orca+ chat we would share its agent's process group, which its supervisor kills when
  # the chat stops; setsid leaves that group so the ship outlives it.
  ORCA_BUILD_COMMIT="$ship_head" ORCA_PLUS_SHIP_FINGERPRINT="${fingerprint:-}" \
    nohup perl -MPOSIX -e 'POSIX::setsid() >= 0 or die "setsid: $!\n"; exec @ARGV or die "exec: $!\n"' \
    "$0" "$@" --detached </dev/null >"$log" 2>&1 &
  echo "orca-plus-ship: running detached (pid $!), log $log"
  exit 0
fi

shipped_commits || true
if [ "$dry" = 1 ]; then
  echo "  would run: Codex review of the unreviewed commits ($reviewer ship)"
else
  review_before_build || exit 1
fi

# Why: a ship cut off mid-copy (before staging, 24.10) left an app without Info.plist that cannot
# start; then there is nothing to ask for a repo count, and the new app goes in all the same.
installed_whole=1
[ -f "$app/Contents/Info.plist" ] && [ -x "$app/Contents/MacOS/Orca Plus" ] || installed_whole=0
[ "$installed_whole" = 0 ] && step "the installed Orca+ is incomplete — installing the new one over it"

# Why: the repo count and Claude org below are read from the running app.
if [ "$dry" = 0 ] && [ "$installed_whole" = 1 ] && ! app_running; then
  step "Orca+ is not running — launch the installed one first"
  launch_orca_plus
  wait_runtime_ready || { step "runtime not ready after 45 minutes — abort, nothing changed"; exit 1; }
fi

step "prune rollback copies, keeping the newest one"
prune_backups

step "backup profile → $backup"
run mkdir -p "$backup"
[ "$dry" = 0 ] && trap drop_unused_backup EXIT
# Why: the profile is live — an agent can delete a temp file mid-copy (rsync 24, or 23 when it goes
# between listing and open); one more pass picks up the rest. state_files are checked below.
# Claude's per-process session records (sessions/<pid>.json) come and go every second; a backup needs none.
# Custom build (orca-plus-ship): Chromium's caches and Claude's rotating .claude.json copies churn the same
# way (31.10: three passes in a row failed on Cache_Data) and are rebuilt by themselves. A file gone between
# listing and open (23) is as live as one gone mid-copy (24): 02.11, two ships died on Local Storage's leveldb.
# Why (Codex 03.11, twice): 23 also means a file that could not be read or written. Only the sender
# losing a source file of the live profile is churn: a line that names the backup, or a receiver step
# (mkstemp, rename), is a failed copy even when it says «No such file or directory».
only_vanished_sources() {
  local line
  while IFS= read -r line; do
    case "$line" in
      '' | *'some files/attrs were not transferred'*) continue ;;
    esac
    case "$line" in
      *"$backup"* | *mkstemp* | *rename* | *receiver* | *generator* | *recv_*) return 1 ;;
    esac
    case "$line" in
      *"$profile/"*'No such file or directory'* | *'vanished'*"$profile/"*) ;;
      *) return 1 ;;
    esac
  done <"$1"
}
# Custom build (orca-plus-ship, 03.11): live SQLite files and sockets stay out of rsync. A database written
# mid-copy fails rsync's check («hash does not match, will redo») and macOS openrsync then dies on the
# redo («unexpected end of file»): three ships out of four on 03.11. Each database is copied below by
# SQLite's own backup, a whole snapshot even while it is written; a socket is nothing to restore.
sqlite_files=(--exclude '*.db' --exclude '*.db-wal' --exclude '*.db-shm' --exclude '*.db-journal'
  --exclude '*.sqlite' --exclude '*.sqlite-wal' --exclude '*.sqlite-shm' --exclude '*.sqlite-journal')
copy_profile() {
  local errors="$backup/rsync-errors.log"
  rsync -a --exclude '/claude-profiles/*/home/sessions/' --exclude '/claude-profiles/*/home/backups/' \
    --exclude '/Cache/' --exclude '/Code Cache/' --exclude '/GPUCache/' \
    --exclude '/DawnGraphiteCache/' --exclude '/DawnWebGPUCache/' --exclude '*.sock' \
    "${sqlite_files[@]}" "$profile/" "$backup/profile/" 2>"$errors" && return 0
  local code=$?
  [ "$code" = 24 ] && return 0
  if [ "$code" = 23 ] && only_vanished_sources "$errors"; then
    return 0
  fi
  cat "$errors" >&2
  return "$code"
}
# Why: macOS openrsync fails the whole pass on one vanished file, so one retry was not always enough.
# Why a plain copy when the snapshot fails: a file named .db that is not SQLite, or one locked past the
# timeout, is still kept; it may be torn, which is what rsync gave before.
copy_databases() {
  local src rel dst
  while IFS= read -r -d '' src; do
    rel="${src#"$profile/"}"
    dst="$backup/profile/$rel"
    mkdir -p "$(dirname "$dst")"
    # Why BEGIN and a read: without one open snapshot every commit of the running app starts the copy over; the
    # 6 GB chat database never finished (22.12, stopped after 35 minutes; 1 minute with it).
    sqlite3 -cmd '.timeout 10000' "$src" 'BEGIN' 'SELECT count(*) FROM sqlite_master' ".backup '$dst'" \
      >/dev/null 2>&1 && continue
    step "WARNING: $rel — no SQLite snapshot (locked or not a database), copied as a plain file"
    # Why the -wal too (Codex 03.11): rsync left it out, and without it the copy lacks what is not
    # checkpointed yet. The -journal is what undoes a half-written commit in a database without a WAL.
    cp -p "$src" "$dst" || return 1
    for side in -wal -shm -journal; do
      [ ! -f "$src$side" ] || cp -p "$src$side" "$dst$side" || return 1
    done
  done < <(find "$profile" \( -path "$profile/Cache" -o -path "$profile/Code Cache" -o -path "$profile/GPUCache" \
    -o -path "$profile/claude-profiles/*/home/sessions" -o -path "$profile/claude-profiles/*/home/backups" \) -prune \
    -o -type f \( -name '*.db' -o -name '*.sqlite' \) -print0)
}
backup_profile() { { copy_profile || copy_profile || copy_profile; } && copy_databases; }
run backup_profile

# A list that cannot be read or written keeps the one saved earlier in this ship; returns 1 when there is none.
save_list() {
  local name="$1" file="$backup/$1" next="$backup/shared/$1.next" ids
  shift
  if ids=$("$@") && printf '%s\n' "$ids" >"$next" && mv "$next" "$file"; then
    return 0
  fi
  if [ -f "$file" ]; then
    step "WARNING: $name not read again — the check after the restart uses the one from before the build"
    return 0
  fi
  step "WARNING: $name not read, and there is no earlier one to compare with"
  return 1
}
# A key that never existed is fine; one gone since the build is said aloud; one that is there but cannot
# be read keeps its earlier line, so losing it in the swap still counts.
key_hashes() {
  local key hash
  for key in "${state_files[@]}"; do
    if hash=$(shasum "$key" 2>/dev/null); then
      printf '%s\n' "$hash"
    elif [ -e "$key" ]; then
      grep -F "  $key" "$backup/state.sha" 2>/dev/null || step "WARNING: ${key##*/} cannot be read — not compared after the restart" >&2
    elif grep -qF "  $key" "$backup/state.sha" 2>/dev/null; then
      step "WARNING: ${key##*/} was there before the build and is gone now — not compared after the restart" >&2
    fi
  done
}
# What the check after the restart compares with. Taken twice: before the build, so a ship that cannot read
# the app stops early, and again right before the quit, because chats and the owner go on changing all of it
# during the 12-minute build (22.12: an automation that deleted itself then ended a good ship as MISMATCH).
snapshot_state() {
  # Why inside shared/: rollback-copies does not take a folder with an unknown name in it for a ship's backup.
  local shared="$backup/shared"
  rm -rf "$shared/next"
  if "$repo/scripts/orca-plus-shared-config-snapshot.sh" save "$shared/next"; then
    rm -rf "$shared/files" && mv "$shared/next/files" "$shared/next/shared.sha" "$shared/" && rmdir "$shared/next" || return 1
  else
    [ -f "$shared/shared.sha" ] || return 1
    step "WARNING: shared configs not saved again — the check after the restart uses the copy from before the build"
  fi
  save_list state.sha key_hashes || return 1
  [ "$installed_whole" = 1 ] || return 0
  save_list repos.count repo_count || return 1
  save_list waits.ids wait_ids || true
  save_list automations.ids automation_ids || true
}
run snapshot_state

if [ "$build" = 1 ]; then
  step "build"
  run env ORCA_BUILD_COMMIT="$ship_head" PATH="$build_path" "$repo/scripts/build-orca-plus-mac.sh"
  if [ "$dry" = 0 ]; then verify_dist; fi
fi
step "new app: $new"

# Why: the long copy happens while the old app still runs; after the quit only two renames are left,
# so a ship killed at any moment never leaves a half-copied app in /Applications (24.10).
staged="$backup/new/Orca Plus.app"
step "stage the new app beside the backup"
run mkdir "$backup/new"
run ditto "$new" "$staged"
run verify_copy "$staged"
# A9: say up front whether the restart will ask the Keychain again (see build-orca-plus-mac.sh).
if [ "$dry" = 1 ]; then
  step "would check signing team"
elif [ "$signing_team" = no-team ]; then
  step "Keychain: the build has no team id — after the restart macOS asks «Always Allow» once (ORCA_PLUS_SIGN_IDENTITY with an Apple certificate ends that)"
else
  step "Keychain: signing team present — the saved keys open without asking (after the first «Always Allow» for this team)"
fi

# Why: a relaunch nobody is at the Mac for misses the Keychain prompt, and Slack, ClickUp and Gmail stay
# unreadable until the next restart (01.11, ship at 05:20). Every build asks again: the Keychain item
# trusts Orca+ one build hash at a time (no team id), and in dark wake macOS refuses the window outright
# («inDarkWake», 28.11 01:39 and 03:10 with the screen unlocked) — Chromium keeps that refusal for the
# whole run. So the swap waits for the owner at the Mac: screen unlocked and a key or mouse touch within
# ORCA_PLUS_SHIP_OWNER_IDLE_S seconds (120). ORCA_PLUS_SHIP_WAIT_OWNER=0 restarts at once.
# Why a here-string: `ioreg | grep -q` under pipefail reads 141 (SIGPIPE) when grep stops early, and a
# locked screen read as unlocked.
screen_locked() { grep -q '"CGSSessionScreenIsLocked"=Yes' <<<"$(ioreg -n Root -d1)"; }
owner_idle_s() { awk '/HIDIdleTime/ { print int($NF / 1000000000); exit }' <<<"$(ioreg -c IOHIDSystem -d 4)"; }
tell_owner() {
  osascript -e 'display notification "Touch the Mac to restart it — then press «Always Allow» in the Keychain window." with title "Orca+ update ready"' >/dev/null 2>&1 || true
}
owner_away() {
  local idle
  idle=$(owner_idle_s || true)
  screen_locked || [ "${idle:-0}" -gt "${ORCA_PLUS_SHIP_OWNER_IDLE_S:-120}" ]
}
if [ "$dry" = 0 ] && [ "${ORCA_PLUS_SHIP_WAIT_OWNER:-1}" != 0 ] && owner_away; then
  step "owner away from the Mac (screen locked or idle) — the restart waits, the Keychain will ask «Always Allow»"
  tell_owner
  waited=0
  while owner_away; do
    sleep 15
    waited=$((waited + 15))
    # Why: one banner at night sinks in Notification Center; the ship has no end of its own.
    [ $((waited % 3600)) = 0 ] && tell_owner
  done
  step "owner back — going on"
  verify_copy "$staged"
fi

step "restart marker for chat ${ORCA_AGENT_SESSION_ID:-<none>}"
# Why not fatal: a marker that fails only means no chat is told; the ship itself is fine.
write_restart_marker || step "restart marker not written — no chat will be told to re-arm"

# Why: a step that fails after the quit must not leave Orca+ closed, nor die without a word in the log.
on_error() {
  step "failed at line $1: $2"
  [ "$dry" = 0 ] && ! app_running && [ -x "$app/Contents/MacOS/Orca Plus" ] && launch_orca_plus
}
trap 'on_error "$LINENO" "$BASH_COMMAND"' ERR

# Why: another ship may have installed a build while this one built or waited; check again before the swap.
if ! { refuse_dropped_commits && refuse_dropped_screen; }; then
  rm -f "$restart_marker"
  drop_unused_backup
  exit 4
fi
# Why not fatal: the lists from before the build are still there.
run snapshot_state || step "WARNING: the state was not read again — the check after the restart uses the one from before the build"
step "quit Orca+ (waits up to 3 minutes)"
if [ "$dry" = 0 ]; then
  osascript -e "tell application id \"$bundle_id\" to quit" || true
  for _ in $(seq 1 180); do
    app_running || break
    sleep 1
  done
  if app_running; then
    step "Orca+ still running after 3 minutes — abort, nothing changed"
    rm -f "$restart_marker"
    exit 1
  fi
fi

step "swap app (old one kept in the backup)"
[ -e "$app" ] && run mv "$app" "$backup/Orca Plus.app.old"
restore_old_app() {
  rm -f "$restart_marker"
  if [ -e "$backup/Orca Plus.app.old" ]; then
    mv "$backup/Orca Plus.app.old" "$app"
    if [ "$installed_whole" = 1 ]; then launch_orca_plus; fi
  fi
  exit 1
}
if [ "$dry" = 0 ]; then
  # Never let the ERR trap launch a bundle that failed verification after the rename.
  trap - ERR EXIT
  if ! mv "$staged" "$app"; then
    step "swap failed — restoring the old app"
    restore_old_app
  fi
  if ! verify_copy "$app"; then
    step "installed app failed verification — restoring the old app"
    rm -f "$restart_marker"
    mv "$app" "$staged" || { step "could not isolate failed app — backup at $backup"; exit 1; }
    restore_old_app
  fi
  trap 'on_error "$LINENO" "$BASH_COMMAND"' ERR
fi
# Why: the next ship's guard must see what is installed now, even if the profile check below fails.
[ "$dry" = 1 ] || git -C "$repo" config orca.installed "$ship_head" || step "could not record the installed commit"

# Why: a registered dist/ copy is what Spotlight, Raycast and `open -b` start next time.
# A copy that was never registered fails with -10814; under set -e that ended the ship before launch.
run /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -u "$new" || true
run "$repo/scripts/orca-plus-open-at-login.sh"

step "launch"
run launch_orca_plus

step "verify profile"
if [ "$dry" = 0 ]; then
  ok=1
  wait_runtime_ready || { echo "runtime not ready after 45 minutes"; ok=0; }
  shasum -c "$backup/state.sha" || ok=0
  if [ -f "$backup/repos.count" ]; then
    [ "$(repo_count)" = "$(cat "$backup/repos.count")" ] || { echo "repo count changed"; ok=0; }
  else
    echo "repo count not compared: the old app was incomplete — now $(repo_count)"
  fi
  for list in automations waits; do
    [ -f "$backup/$list.ids" ] || continue
    if ! now_ids=$(list_ids "$list"); then
      echo "$list not read after the restart"
      ok=0
      continue
    fi
    if ! lost=$(printf '%s\n' "$now_ids" | ids_lost "$backup/$list.ids"); then
      echo "$list not compared"
      ok=0
      continue
    fi
    [ -z "$lost" ] || { echo "$list lost: $(echo $lost)"; ok=0; }
  done
  "$repo/scripts/orca-plus-shared-config-snapshot.sh" check "$backup/shared" || ok=0
  claude_org_matches || ok=0
  commit=$(git -C "$repo" rev-parse --short "$verified_commit")
  # Why: HQ+ shows the ship in thread job/ship, so nobody has to ask whether it landed (24.10).
  if [ "$ok" = 1 ]; then
    # The profile checks can wait 45 minutes for Keychain. Do not record a superseded ship.
    verify_copy "$app" || { step "installed package no longer verified — ship not recorded"; exit 1; }
    step "OK — Orca+ $version installed, profile intact. Backup: $backup"
    # C5: the next ship and `orca hq merge-slot` count commits from here. Revert: git config --unset orca.shipped.
    git -C "$repo" config orca.shipped "$verified_commit" || step "could not record the shipped commit"
    orca_plus_cli hq job --job ship --did "Orca+ $version installed ($commit), profile intact${review_said:+; $review_said}" >/dev/null || true
    # Custom build (rollback-copies): only a verified pair (old app + profile) may replace older copies.
    old_exe="$backup/Orca Plus.app.old/Contents/MacOS/Orca Plus"
    if [ -f "$backup/Orca Plus.app.old/Contents/Info.plist" ] && [ -f "$old_exe" ] && [ ! -L "$old_exe" ] && [ -x "$old_exe" ]; then
      date -u +%Y-%m-%dT%H:%M:%SZ >"$backup/.orca-plus-rollback-complete"
      step "prune rollback copies, keeping only this one"
      prune_backups "$backup"
    else
      step "no old app in $backup — older rollback copies stay"
    fi
  else
    step "MISMATCH — check above. Old app and profile are in $backup"
    orca_plus_cli hq job --job ship --found "Orca+ $version ($commit) installed, profile check failed; old app and profile in $backup" \
      --ask "Roll back to the backup?" --options "roll back|keep" >/dev/null || true
    exit 1
  fi
fi
