#!/usr/bin/env bash
# Self-test for scripts/sync-upstream.sh against a throwaway fake upstream (no network, no pnpm).
#
#   T1 clean upstream change           → exit 0, the new upstream merged into custom, our commit keeps its hash
#   T2 conflicting upstream change     → exit 1, report names the file and the feature, merge paused
#   T3 manual resolve + --continue     → exit 0, resolution recorded by rerere
#   T4 same conflict again (replay)    → exit 0 without a human, rerere reapplies the resolution
#   T5 new conflict in --unattended    → exit 1, merge aborted, custom untouched
#   T6 failing checks in --unattended  → exit 2, custom rolled back
#   T7 local commit on the main mirror → exit 3
#   T8–T11 sync-upstream-tests.sh triage with a fake vitest: flaky passes on retry, only known
#          failures pass, a new failure fails, a crash without a failed file fails
#   T12–T16 sync-upstream-scheduled.sh skips on a dirty tree, another branch, a held lock, a
#          running dev build and a sync in progress, and otherwise runs the sync and returns its code
#   T17 --publish after a verified sync  → exit 0, fork's custom equals custom, its main mirrors upstream
#   T18 --publish when that remote moved → exit 4, the foreign commit survives, custom intact
#   T19 a resolution that drops our line → exit 5, guard names it, publish blocked until
#       SYNC_GUARD_ACCEPT explains it with the fingerprint of these findings (an older acceptance
#       file covers none of a new loss); --unattended rolls back instead
#   T23 --ci-verify                      → no local checks, stack pushed to sync/<ts>, the sync
#       branch's own workflow dispatched and its run id taken from the answer, workflow
#       dispatched with the fork's old custom as the lease; custom itself not pushed;
#       --ci-verify with --publish refused
#   T24 a dispatch answer without a run id → exit 3, no run recorded
#   T25 a promotion the workflow made refreshes the lease; an unrelated remote move does not
#   T26 a resent stack (nothing new upstream) runs the guard against the published one first
#       and an earlier unexplained guard finding still blocks it
#   T36 a second sync over a merge is another merge: no hash of ours changes
#   T37 the fork's custom has a commit ours lacks → exit 5, nothing sent; merged in → sent
#   T38 SYNC_UPSTREAM pins the upstream commit: a resend pulls in nothing newer
#   T40 checks upstream brought are turned off by file name, ours stay, a refusing gh fails nothing
#   T39 a merge in progress stops the wrapper and a new sync
#   T27–T31 wrapper: a red run rolls local custom back (not if it moved or is open in another
#       worktree), a lost run is not taken for red, a check-only green run does not claim publication
#   T20–T22 scheduled wrapper: runs only every SYNC_EVERY_DAYS, hands a stop to an agent via the
#       orca-plus CLI (not with SYNC_AGENT=0), skips while an agent works in the checkout
set -euo pipefail

SYNC="$(cd "$(dirname "$0")" && pwd)/sync-upstream.sh"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/sync-upstream-test.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

# No test may reach the real GitHub; those that need gh put their own stub in front.
mkdir -p "$WORK/no-gh"
printf '#!/bin/sh\nexit 1\n' >"$WORK/no-gh/gh"
chmod +x "$WORK/no-gh/gh"
export PATH="$WORK/no-gh:$PATH"

PASS=0
FAIL=0
check() {
  if eval "$2"; then
    PASS=$((PASS + 1)); echo "  ok   $1"
  else
    FAIL=$((FAIL + 1)); echo "  FAIL $1"; printf '%s\n' "${OUT:-}" | tail -8 | sed 's/^/       | /'
  fi
}

g() { git -c user.name=test -c user.email=test@example.com -c commit.gpgsign=false "$@"; }

# Runs the sync script in the fork; stores its exit code in RC and its output in OUT.
sync_run() {
  set +e
  OUT=$(cd "$WORK/fork" && "$SYNC" "$@" 2>&1)
  RC=$?
  set -e
}

# The `guard-accept <fingerprint>` lines the last run asked for.
accept_lines() { printf '%s\n' "$OUT" | sed -n 's/^ *\(guard-accept [0-9a-f][0-9a-f]*\)$/\1/p' | sort -u; }

upstream_commit() { # file content message
  (cd "$WORK/up-work" && printf '%s\n' "$2" >"$1" && g add "$1" && g commit -qm "$3" && g push -q origin main)
}

# --- fixture: fake upstream + fork with one feature commit --------------------------------------
g init -q --bare -b main "$WORK/upstream.git"
g clone -q "$WORK/upstream.git" "$WORK/up-work" 2>/dev/null
(cd "$WORK/up-work" && printf 'line1\nline2\nline3\n' >app.txt && printf 'x\n' >other.txt \
  && g add . && g commit -qm "upstream: initial" && g push -q origin main)

g clone -q -o upstream "$WORK/upstream.git" "$WORK/fork"
cd "$WORK/fork"
git config rerere.enabled true
git config rerere.autoupdate true
git config user.name test
git config user.email test@example.com
git checkout -q -b custom
printf 'line1\nline2 FEATURE\nline3\n' >app.txt
g commit -qam "custom(demo): tweak line2" -m "Custom-Feature: demo-feature"
FEATURE=$(git rev-parse HEAD)
git checkout -q main
cd - >/dev/null

echo "T1 clean upstream change"
upstream_commit other.txt "y" "upstream: touch other"
sync_run --skip-checks
check "exit 0" '[ "$RC" = 0 ]'
check "custom contains new upstream" '(cd "$WORK/fork" && git merge-base --is-ancestor upstream/main custom)'
check "main mirrors upstream" '[ "$(cd "$WORK/fork" && git rev-parse main)" = "$(cd "$WORK/fork" && git rev-parse upstream/main)" ]'
check "our commit keeps its hash" '(cd "$WORK/fork" && git merge-base --is-ancestor "$FEATURE" custom && [ "$(git rev-list --merges --count upstream/main..custom)" = 1 ])'
check "report says the merge is done" 'printf "%s" "$OUT" | grep -q "## OK — custom обновлён до upstream"'
check "returned to original branch" '[ "$(cd "$WORK/fork" && git branch --show-current)" = main ]'

echo "T2 conflicting upstream change"
PRE_T2_CUSTOM=$(cd "$WORK/fork" && git rev-parse custom)
PRE_T2_UPSTREAM=$(cd "$WORK/fork" && git rev-parse upstream/main)
upstream_commit app.txt $'line1\nline2 UPSTREAM\nline3' "upstream: rewrite line2"
sync_run --skip-checks
check "exit 1" '[ "$RC" = 1 ]'
check "report names the file" 'printf "%s" "$OUT" | grep -q -- "- app.txt"'
check "report names the feature" 'printf "%s" "$OUT" | grep -q "наш .*\[demo-feature\] custom(demo): tweak line2"'
check "report names the upstream commit" 'printf "%s" "$OUT" | grep -q "upstream: rewrite line2"'
check "merge left in progress" '[ -f "$WORK/fork/.git/MERGE_HEAD" ]'
sync_run --skip-checks
check "T39 a new sync refuses while it is → exit 3" '[ "$RC" = 3 ] && printf "%s" "$OUT" | grep -q "merge уже идёт"'

echo "T3 manual resolve + --continue"
(cd "$WORK/fork" && printf 'line1\nline2 UPSTREAM+FEATURE\nline3\n' >app.txt && git add app.txt)
# Why: the merge rewrites our line, which the guard reports; this explanation accepts it.
printf 'demo-feature: line2 merged with upstream on purpose (test)\n' >"$WORK/accept-line2.md"
export SYNC_GUARD_ACCEPT="$WORK/accept-line2.md"
sync_run --continue --skip-checks
check "an explanation without the fingerprint accepts nothing → exit 5" '[ "$RC" = 5 ] && printf "%s" "$OUT" | grep -q "guard-accept "'
accept_lines >>"$WORK/accept-line2.md"
check "resolution committed" '(cd "$WORK/fork" && git show custom:app.txt | grep -qx "line2 UPSTREAM+FEATURE")'
check "rerere cache has an entry" '[ -n "$(ls "$WORK/fork/.git/rr-cache" 2>/dev/null)" ]'

echo "T4 same conflict again → rerere replays it"
(cd "$WORK/fork" && git update-ref refs/heads/custom "$PRE_T2_CUSTOM" \
  && git checkout -q main && git reset -q --hard "$PRE_T2_UPSTREAM")
sync_run --skip-checks
check "exit 0 without a human" '[ "$RC" = 0 ]'
check "report says rerere replayed" 'printf "%s" "$OUT" | grep -q "rerere применил сохранённое решение: app.txt"'
check "same resolution as by hand" '(cd "$WORK/fork" && git show custom:app.txt | grep -qx "line2 UPSTREAM+FEATURE")'
unset SYNC_GUARD_ACCEPT

echo "T5 new conflict in --unattended"
BEFORE=$(cd "$WORK/fork" && git rev-parse custom)
upstream_commit app.txt $'line1\nline2 UPSTREAM v2\nline3' "upstream: rewrite line2 again"
sync_run --skip-checks --unattended
check "exit 1" '[ "$RC" = 1 ]'
check "no merge left behind" '[ ! -f "$WORK/fork/.git/MERGE_HEAD" ]'
check "custom untouched" '[ "$(cd "$WORK/fork" && git rev-parse custom)" = "$BEFORE" ]'
check "back on original branch" '[ "$(cd "$WORK/fork" && git branch --show-current)" = main ]'

echo "T6 failing checks in --unattended → rollback"
# Re-base the feature on upstream by hand so only the checks can fail.
(cd "$WORK/fork" && git checkout -q custom && git reset -q --hard upstream/main \
  && printf 'line1\nline2 UPSTREAM v2 FEATURE\nline3\n' >app.txt \
  && g commit -qam "custom(demo): tweak line2" -m "Custom-Feature: demo-feature" && git checkout -q main)
upstream_commit other.txt "z" "upstream: touch other again"
BEFORE=$(cd "$WORK/fork" && git rev-parse custom)
SYNC_CHECKS_CMD='echo boom >&2; exit 1' sync_run --unattended
check "exit 2" '[ "$RC" = 2 ]'
check "failing output in report" 'printf "%s" "$OUT" | grep -q "boom"'
check "custom rolled back" '[ "$(cd "$WORK/fork" && git rev-parse custom)" = "$BEFORE" ]'

echo "T7 local commit on the main mirror"
(cd "$WORK/fork" && printf 'oops\n' >oops.txt && git add oops.txt && g commit -qm "oops on main")
upstream_commit other.txt "w" "upstream: yet another"
sync_run --skip-checks
check "exit 3" '[ "$RC" = 3 ]'
check "report lists the stray commit" 'printf "%s" "$OUT" | grep -q "oops on main"'

echo "T8–T11 test triage (fake vitest)"
TESTS="$(cd "$(dirname "$SYNC")" && pwd)/sync-upstream-tests.sh"
# Why a throwaway checkout with a fixture list: the live list changes with the repo (a moved file
# once failed T9 on a good runner), and the runner has no override that could reach a real sync.
KNOWN_FILE=src/known/fixture.test.ts
g init -q "$WORK/triage-repo"
REPO_ROOT=$(cd "$WORK/triage-repo" && pwd -P)
mkdir -p "$REPO_ROOT/scripts"
cp "$TESTS" "$(dirname "$TESTS")/sync-upstream-test-triage.mjs" "$REPO_ROOT/scripts/"
printf '# fixture\n%s\n' "$KNOWN_FILE" >"$REPO_ROOT/scripts/sync-known-test-failures.txt"
TESTS="$REPO_ROOT/scripts/sync-upstream-tests.sh"
# Fake vitest: FAKE_FIRST / FAKE_RETRY are the files failing on the first run / on the retry.
cat >"$WORK/fake-vitest.sh" <<'FAKE'
#!/usr/bin/env bash
out=""; retry=0
for a in "$@"; do
  case "$a" in
    --outputFile.json=*) out=${a#--outputFile.json=} ;;
    src/*) retry=1 ;;
  esac
done
failing=$FAKE_FIRST
[ "$retry" = 1 ] && failing=$FAKE_RETRY
[ "${FAKE_NO_REPORT:-0}" = 1 ] && exit 1
{
  printf '{"testResults":['
  sep=""
  for f in $FAKE_ALL; do
    st=passed
    for x in $failing; do [ "$x" = "$f" ] && st=failed; done
    printf '%s{"name":"%s/%s","status":"%s"}' "$sep" "$REPO_ROOT" "$f" "$st"; sep=","
  done
  printf ']}'
} >"$out"
[ -z "$failing" ]
FAKE
triage_run() {
  set +e
  OUT=$(cd "$REPO_ROOT" && REPO_ROOT="$REPO_ROOT" SYNC_VITEST_CMD="bash $WORK/fake-vitest.sh" \
    bash "$TESTS" "$WORK/triage" full 2>&1)
  RC=$?
  set -e
}
export FAKE_ALL="src/a.test.ts src/b.test.ts $KNOWN_FILE"

FAKE_FIRST="src/a.test.ts" FAKE_RETRY="" triage_run
check "T8 flaky passes on retry" '[ "$RC" = 0 ] && printf "%s" "$OUT" | grep -q "NOTE: flaky, passed on retry: src/a.test.ts"'

FAKE_FIRST="src/a.test.ts $KNOWN_FILE" FAKE_RETRY="$KNOWN_FILE" triage_run
check "T9 only known failures pass" '[ "$RC" = 0 ] && printf "%s" "$OUT" | grep -q "NOTE: only known failures remain: $KNOWN_FILE"'

FAKE_FIRST="src/b.test.ts $KNOWN_FILE" FAKE_RETRY="src/b.test.ts $KNOWN_FILE" triage_run
check "T10 new failure fails" '[ "$RC" = 1 ] && printf "%s" "$OUT" | grep -q "NOTE: new failures (not in sync-known-test-failures.txt): src/b.test.ts"'

FAKE_NO_REPORT=1 FAKE_FIRST="" FAKE_RETRY="" triage_run
check "T11 crash without a report fails" '[ "$RC" = 1 ]'

echo "T12–T16 scheduled wrapper (stub sync)"
SCHED="$(cd "$(dirname "$SYNC")" && pwd)/sync-upstream-scheduled.sh"
S="$WORK/sched"
g init -q -b custom "$S"
S=$(cd "$S" && pwd) # Why: TMPDIR may end in "/"; the wrapper matches the dev process by its pwd path
mkdir -p "$S/scripts"
cp "$SCHED" "$S/scripts/"
cp "$(dirname "$SCHED")/sync-upstream-agent-brief.md" "$(dirname "$SCHED")/sync-upstream-rollback.sh" \
  "$(dirname "$SCHED")/sync-upstream-workflows.sh" "$S/scripts/"
printf '#!/usr/bin/env bash\necho "stub sync $*"; mkdir -p .git/custom-sync; echo "## OK — stub" >.git/custom-sync/last-report.md; exit ${STUB_CODE:-0}\n' \
  >"$S/scripts/sync-upstream.sh"
chmod +x "$S/scripts/"*.sh
(cd "$S" && printf 'a\n' >f.txt && g add . && g commit -qm init)
# Stub orca-plus: logs its args; `worktree ps` prints $STUB_PS (no agents by default).
mkdir -p "$WORK/bin"
cat >"$WORK/bin/orca-plus" <<STUB
#!/usr/bin/env bash
echo "\$*" >>"$WORK/orca-plus.log"
empty='{"worktrees":[]}'
if [ "\$1" = worktree ]; then printf '%s' "\${STUB_PS:-\$empty}"; fi
exit 0
STUB
chmod +x "$WORK/bin/orca-plus"
sched_run() {
  set +e
  OUT=$(cd "$S" && PATH="$WORK/bin:$PATH" SYNC_NO_NOTIFY=1 SYNC_UPSTREAM_CHECK= SYNC_EVERY_DAYS="${EVERY:-0}" \
    bash scripts/sync-upstream-scheduled.sh 2>&1)
  RC=$?
  set -e
}

(cd "$S" && printf 'b\n' >f.txt)
sched_run
check "T12 dirty tree → skip, sync not run" '[ "$RC" = 0 ] && printf "%s" "$OUT" | grep -q "skip: uncommitted" && ! printf "%s" "$OUT" | grep -q "stub sync"'
printf '#!/bin/sh\necho ran >>"%s"\n' "$WORK/upstream.log" >"$WORK/upstream-check.sh"
chmod +x "$WORK/upstream-check.sh"
OUT=$(cd "$S" && PATH="$WORK/bin:$PATH" SYNC_NO_NOTIFY=1 SYNC_UPSTREAM_CHECK="$WORK/upstream-check.sh" \
  bash scripts/sync-upstream-scheduled.sh 2>&1)
check "T12b the weekly upstream check runs even when the sync skips" 'grep -q ran "$WORK/upstream.log" && printf "%s" "$OUT" | grep -q "skip: uncommitted"'
(cd "$S" && git checkout -q f.txt && git checkout -q -b topic)
sched_run
check "T13 other branch → skip" '[ "$RC" = 0 ] && printf "%s" "$OUT" | grep -q "skip: checked out on .topic."'
(cd "$S" && git checkout -q custom && mkdir .git/custom-sync/scheduled.lock)
sched_run
check "T14 held lock → skip" '[ "$RC" = 0 ] && printf "%s" "$OUT" | grep -q "skip: another scheduled sync"'
rmdir "$S/.git/custom-sync/scheduled.lock"
FAKE_APP="$S/out/electron-dev/abc/Orca Custom.app/Contents"
mkdir -p "$FAKE_APP/MacOS" "$FAKE_APP/Frameworks"
printf 'sleep 30\n' >"$FAKE_APP/MacOS/Electron"
printf 'sleep 30\n' >"$FAKE_APP/Frameworks/chrome_crashpad_handler"
bash "$FAKE_APP/Frameworks/chrome_crashpad_handler" &
FAKE_HELPER=$!
sleep 0.3
sched_run
check "T15a orphaned dev helper alone → no skip" '! printf "%s" "$OUT" | grep -q "skip: a dev build"'
bash "$FAKE_APP/MacOS/Electron" . &
FAKE_DEV=$!
sleep 0.3
sched_run
kill "$FAKE_DEV" "$FAKE_HELPER" 2>/dev/null || true
wait "$FAKE_DEV" "$FAKE_HELPER" 2>/dev/null || true
check "T15 running dev build → skip" '[ "$RC" = 0 ] && printf "%s" "$OUT" | grep -q "skip: a dev build"'
rm -rf "$S/out"
touch "$S/.git/custom-sync/state"
sched_run
check "T15b sync in progress (state file) → skip" '[ "$RC" = 0 ] && printf "%s" "$OUT" | grep -q "skip: a sync is already in progress"'
rm -f "$S/.git/custom-sync/state"
(cd "$S" && git rev-parse HEAD >.git/MERGE_HEAD)
sched_run
check "T39 merge in progress → skip" '[ "$RC" = 0 ] && printf "%s" "$OUT" | grep -q "skip: a merge is in progress"'
rm -f "$S/.git/MERGE_HEAD"
SYNC_AGENT=0 STUB_CODE=2 sched_run
check "T16 clean → runs --unattended, returns its code" '[ "$RC" = 2 ] && printf "%s" "$OUT" | grep -q "stub sync --unattended"'
check "T16 scheduled run hands the checks to GitHub" 'printf "%s" "$OUT" | grep -q "stub sync --unattended --ci-verify"'
check "T16 lock released" '[ ! -d "$S/.git/custom-sync/scheduled.lock" ]'
check "T16 SYNC_AGENT=0 → no agent" '! grep -q "agent launch" "$WORK/orca-plus.log" 2>/dev/null'

echo "T20–T22 scheduled cadence, agent handoff, busy checkout"
EVERY=3 sched_run
check "T20 within 3 days of the last run → skip" '[ "$RC" = 0 ] && printf "%s" "$OUT" | grep -q "skip: not due" && ! printf "%s" "$OUT" | grep -q "stub sync"'
rm -f "$S/.git/custom-sync/scheduled.last-run"
EVERY=3 sched_run
check "T20 never ran → runs" 'printf "%s" "$OUT" | grep -q "stub sync"'
STUB_CODE=1 sched_run
check "T21 conflict → agent launched in this checkout" '[ "$RC" = 1 ] && grep -q "agent launch --agent claude --worktree path:$S" "$WORK/orca-plus.log"'
check "T21 brief carries the exit code" 'grep -q "Exit code: 1" "$WORK/orca-plus.log"'
STUB_PS="{\"worktrees\":[{\"path\":\"$S\",\"agents\":[{\"state\":\"working\"}]}]}" sched_run
check "T22 agent working here → skip" '[ "$RC" = 0 ] && printf "%s" "$OUT" | grep -q "skip: an agent is working"'

echo "T17 --publish after a verified sync"
g init -q --bare -b main "$WORK/published.git"
(cd "$WORK/fork" && git remote add origin "$WORK/published.git" && git checkout -q main && git reset -q --hard upstream/main)
upstream_commit other.txt "publish-1" "upstream: before first publish"
SYNC_CHECKS_CMD=true sync_run --publish
check "T17 exit 0" '[ "$RC" = 0 ]'
check "T17 remote custom equals custom" '[ "$(git --git-dir="$WORK/published.git" rev-parse custom)" = "$(cd "$WORK/fork" && git rev-parse custom)" ]'
check "T17 remote main mirrors upstream" '[ "$(git --git-dir="$WORK/published.git" rev-parse main)" = "$(cd "$WORK/fork" && git rev-parse upstream/main)" ]'
check "T17 report says published" 'printf "%s" "$OUT" | grep -q "Опубликовано"'

echo "T18 --publish when the remote moved"
g clone -q "$WORK/published.git" "$WORK/pub-other"
(cd "$WORK/pub-other" && git checkout -q custom && printf 'foreign\n' >foreign.txt && g add foreign.txt && g commit -qm "someone else" && g push -q origin custom)
FOREIGN=$(git --git-dir="$WORK/published.git" rev-parse custom)
PRE_T18_CUSTOM=$(cd "$WORK/fork" && git rev-parse custom)
upstream_commit other.txt "publish-2" "upstream: before second publish"
SYNC_CHECKS_CMD=true sync_run --publish
check "T18 exit 4" '[ "$RC" = 4 ]'
check "T18 foreign commit kept" '[ "$(git --git-dir="$WORK/published.git" rev-parse custom)" = "$FOREIGN" ]'
check "T18 mirror still follows upstream" '[ "$(git --git-dir="$WORK/published.git" rev-parse main)" = "$(cd "$WORK/fork" && git rev-parse upstream/main)" ]'
check "T18 upstream merged, not rolled back" '[ "$(cd "$WORK/fork" && git rev-parse custom)" != "$PRE_T18_CUSTOM" ] && (cd "$WORK/fork" && git merge-base --is-ancestor upstream/main custom)'

echo "T19 guard: a resolution that drops our line"
(cd "$WORK/fork" && git checkout -q custom && printf 'feature-b keeps this line\n' >>other.txt \
  && g commit -qam "custom(demo-b): add a line to other" -m "Custom-Feature: demo-b" && git checkout -q main)
upstream_commit other.txt "upstream-owns-other" "upstream: rewrite other"
sync_run --skip-checks
check "T19 conflict first" '[ "$RC" = 1 ]'
(cd "$WORK/fork" && printf 'upstream-owns-other\n' >other.txt && git add other.txt)
SYNC_CHECKS_CMD=true sync_run --continue --publish
check "T19 exit 5" '[ "$RC" = 5 ]'
check "T19 guard names the feature and the line" 'printf "%s" "$OUT" | grep -q "\[demo-b\]" && grep -rq "feature-b keeps this line" "$WORK/fork/.git/custom-sync/logs/"'
check "T19 not published" '[ "$(git --git-dir="$WORK/published.git" rev-parse custom)" != "$(cd "$WORK/fork" && git rev-parse custom)" ]'
sync_run --publish
check "T19 a rerun with nothing new still refuses to publish" '[ "$RC" = 5 ] && printf "%s" "$OUT" | grep -q "не принята"'
printf 'demo-b: upstream took over other.txt on purpose (test)\n' >"$WORK/accept.md"
accept_lines >>"$WORK/accept.md"
# Why CRLF: a file saved with Windows line endings must still accept.
awk '{ printf "%s\r\n", $0 }' "$WORK/accept.md" >"$WORK/accept.tmp" && mv "$WORK/accept.tmp" "$WORK/accept.md"
(cd "$WORK/fork" && git fetch -q origin)
SYNC_GUARD_ACCEPT="$WORK/accept.md" sync_run --publish
check "T19 explanation in the report" 'printf "%s" "$OUT" | grep -q "upstream took over other.txt"'
check "T37 --publish: the fork has a commit ours lacks → exit 5, not overwritten" '[ "$RC" = 5 ] && printf "%s" "$OUT" | grep -q "someone else" && [ "$(git --git-dir="$WORK/published.git" rev-parse custom)" = "$FOREIGN" ]'
(cd "$WORK/fork" && git checkout -q custom && g merge -q --no-edit origin/custom && git checkout -q main)
SYNC_GUARD_ACCEPT="$WORK/accept.md" sync_run --publish
check "T19 explained → exit 0" '[ "$RC" = 0 ]'
(cd "$WORK/fork" && git checkout -q custom && printf 'feature-c keeps this one too\n' >>other.txt \
  && g commit -qam "custom(demo-c): another line" -m "Custom-Feature: demo-c" && git checkout -q main)
BEFORE=$(cd "$WORK/fork" && git rev-parse custom)
# A hand resolution drops our line; rerere remembers it, so the same conflict met again drops it alone.
upstream_commit other.txt "upstream-rewrites-other" "upstream: rewrite other again"
sync_run --skip-checks
(cd "$WORK/fork" && printf 'upstream-rewrites-other\n' >other.txt && git add other.txt)
sync_run --continue --skip-checks
(cd "$WORK/fork" && git update-ref refs/heads/custom "$BEFORE" && rm -f .git/custom-sync/guard-blocked)
SYNC_CHECKS_CMD=true sync_run --unattended
check "T19 --unattended: a silently dropped line → exit 5" '[ "$RC" = 5 ] && printf "%s" "$OUT" | grep -q "demo-c"'
check "T19 --unattended: rolled back" '[ "$(cd "$WORK/fork" && git rev-parse custom)" = "$BEFORE" ]'
check "T19 --unattended: the report on the discarded stack blocks nothing later" '[ ! -f "$WORK/fork/.git/custom-sync/guard-blocked" ]'

echo "T23 --ci-verify hands the checks to GitHub"
mkdir -p "$WORK/gh-bin"
cat >"$WORK/gh-bin/gh" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$GH_LOG"
# Why: the dispatch answers with the run it created; STUB_RUN_ID= stands for an answer without one.
case "$1" in api) printf '%s\n' "${STUB_RUN_ID-4242}" ;; esac
exit 0
STUB
chmod +x "$WORK/gh-bin/gh"
export GH_LOG="$WORK/gh.log"
: >"$GH_LOG"
(cd "$WORK/fork" && git fetch -q origin)
OLD_PUB=$(git --git-dir="$WORK/published.git" rev-parse custom)
printf "demo-c: upstream rewrote the file on purpose (test)\n" >>"$WORK/accept.md"
# Another file, so the conflict above stays the one rerere knows.
upstream_commit ci.txt "ci-1" "upstream: before ci verify"
OLD_LOCAL=$(cd "$WORK/fork" && git rev-parse custom)
t23_run() {
  set +e
  OUT=$(cd "$WORK/fork" && PATH="$WORK/gh-bin:$PATH" SYNC_CHECKS_CMD=false SYNC_GUARD_ACCEPT="$WORK/accept.md" "$SYNC" --ci-verify 2>&1)
  RC=$?
  set -e
}
# First without the new loss's fingerprint: blocked, nothing sent. Then the same sync again, accepted.
t23_run
check "T23 an older acceptance does not cover a new loss → exit 5, nothing sent" '[ "$RC" = 5 ] && [ ! -s "$GH_LOG" ]'
accept_lines >>"$WORK/accept.md"
(cd "$WORK/fork" && git update-ref refs/heads/custom "$OLD_LOCAL" && rm -f .git/custom-sync/guard-blocked)
t23_run
NEW_CUSTOM=$(cd "$WORK/fork" && git rev-parse custom)
check "T23 exit 0 although local checks would fail" '[ "$RC" = 0 ]'
check "T23 stack pushed to sync/<ts>" '[ "$(git --git-dir="$WORK/published.git" for-each-ref --format="%(objectname)" "refs/heads/sync/*")" = "$NEW_CUSTOM" ]'
check "T23 fork custom untouched" '[ "$(git --git-dir="$WORK/published.git" rev-parse custom)" = "$OLD_PUB" ]'
check "T23 workflow dispatched with the lease" 'grep -q "actions/workflows/sync-verify.yml/dispatches .*inputs\[expect_target\]=$OLD_PUB -f inputs\[target\]=custom -f inputs\[promote\]=true" "$GH_LOG"'
check "T23 the candidate's own workflow definition runs (ref = sync branch)" 'grep -q "dispatches -f ref=sync/" "$GH_LOG"'
check "T23 run id taken from the dispatch answer, no run listing" '! grep -q "^run list" "$GH_LOG"'
check "T23 run recorded for the wrapper" '[ "$(cut -d" " -f2-6 "$WORK/fork/.git/custom-sync/ci-run")" = "4242 $NEW_CUSTOM $OLD_PUB true $OLD_LOCAL" ]'
check "T23 report links the run" 'printf "%s" "$OUT" | grep -q "actions/runs/4242"'
sync_run --ci-verify --publish
check "T23 --ci-verify --publish refused" '[ "$RC" = 3 ]'

ci_run() { # extra env assignments, then sync args
  set +e
  OUT=$(cd "$WORK/fork" && env PATH="$WORK/gh-bin:$PATH" SYNC_CHECKS_CMD=false "$@" 2>&1)
  RC=$?
  set -e
}
dispatches() { grep -c "dispatches" "$GH_LOG" || true; }

echo "T24 a dispatch answer without a run id is not guessed"
(cd "$WORK/fork" && git checkout -q custom && printf 'extra\n' >t24.txt && git add t24.txt \
  && g commit -qm "custom(demo-d): t24" -m "Custom-Feature: demo-d" && git checkout -q main)
BEFORE=$(cd "$WORK/fork" && git rev-parse custom)
upstream_commit other.txt "ci-2" "upstream: before an unanswered dispatch"
ci_run STUB_RUN_ID= "$SYNC" --ci-verify --unattended
CANDIDATE=$(cd "$WORK/fork" && git rev-parse custom)
check "T24 exit 6 (outcome unknown)" '[ "$RC" = 6 ]'
check "T24 no run recorded for the wrapper" '[ ! -f "$WORK/fork/.git/custom-sync/ci-run" ]'
check "T24 the candidate stays on local custom" '[ "$CANDIDATE" != "$BEFORE" ] && (cd "$WORK/fork" && git merge-base --is-ancestor upstream/main custom)'
check "T24 the possible promotion is recorded for the lease" 'grep -q " custom ? $CANDIDATE " "$WORK/fork/.git/custom-sync/ci-promotions"'
# The fork refuses the sync branch; meanwhile someone commits on local custom.
(cd "$WORK/fork" && git update-ref refs/heads/custom "$BEFORE")
mkdir -p "$WORK/published.git/hooks"
cat >"$WORK/published.git/hooks/pre-receive" <<HOOK
#!/usr/bin/env bash
unset GIT_DIR GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
if [ -f "$WORK/push-moves-custom" ]; then
  tip=\$(git -C "$WORK/fork" rev-parse custom)
  git -C "$WORK/fork" update-ref refs/heads/custom "\$(git -C "$WORK/fork" commit-tree -p "\$tip" -m someone "\$tip^{tree}")"
fi
grep -q " refs/heads/sync/" && exit 1
exit 0
HOOK
chmod +x "$WORK/published.git/hooks/pre-receive"
upstream_commit other.txt "ci-2b" "upstream: before a refused push"
ci_run "$SYNC" --ci-verify --unattended
check "T24 --unattended: a stack GitHub never took leaves local custom on its old head" '[ "$RC" = 3 ] && [ "$(cd "$WORK/fork" && git rev-parse custom)" = "$BEFORE" ]'
touch "$WORK/push-moves-custom"
upstream_commit other.txt "ci-2c" "upstream: before a refused push, custom moving"
ci_run "$SYNC" --ci-verify --unattended
MOVED_TIP=$(cd "$WORK/fork" && git rev-parse custom)
check "T24 a commit made on custom meanwhile is not rolled back" '[ "$RC" = 3 ] && [ "$MOVED_TIP" != "$BEFORE" ] && [ "$(cd "$WORK/fork" && git log -1 --format=%s custom)" = someone ] && printf "%s" "$OUT" | grep -q "не откатан"'
rm -f "$WORK/published.git/hooks/pre-receive" "$WORK/push-moves-custom"
(cd "$WORK/fork" && git update-ref refs/heads/custom "$BEFORE")

echo "T25 a confirmed promotion refreshes the lease"
ci_run "$SYNC" --ci-verify
PROMOTED=$(cd "$WORK/fork" && git rev-parse custom)
check "T25 dispatched" '[ "$RC" = 0 ] && grep -q "^[^ ]* 4242 $PROMOTED " "$WORK/fork/.git/custom-sync/ci-run"'
check "T36 a sync over earlier merges adds one more merge, every old commit stays" '(cd "$WORK/fork" && git merge-base --is-ancestor "$BEFORE" custom && [ "$(git rev-list --merges --count "$BEFORE..custom" --not upstream/main)" = 1 ])'
# The workflow moves the fork's custom; the local tracking ref still shows the old head.
git --git-dir="$WORK/published.git" update-ref refs/heads/custom "$PROMOTED"
BEFORE_DISPATCHES=$(dispatches)
ci_run "$SYNC" --ci-verify
check "T25 next run sees the promoted head: nothing to check" '[ "$RC" = 0 ] && printf "%s" "$OUT" | grep -q "Проверка не нужна" && [ "$(dispatches)" = "$BEFORE_DISPATCHES" ]'
check "T25 tracking ref = promoted head" '[ "$(cd "$WORK/fork" && git rev-parse origin/custom)" = "$PROMOTED" ]'
FOREIGN_PUB=$(cd "$WORK/fork" && git commit-tree -p "$PROMOTED" -m foreign "$PROMOTED^{tree}")
(cd "$WORK/fork" && git push -q origin "$FOREIGN_PUB:refs/heads/custom" && git update-ref refs/remotes/origin/custom "$PROMOTED")
# Recorded: we sent SENT over the lease PROMOTED; the fork moved to FOREIGN_PUB instead.
SENT=$(cd "$WORK/fork" && git commit-tree -p "$PROMOTED" -m sent "$PROMOTED^{tree}")
printf '%s custom 4243 %s %s\n' "$WORK/published.git" "$SENT" "$PROMOTED" >"$WORK/fork/.git/custom-sync/ci-promotions"
ci_run "$SYNC" --ci-verify
check "T25 an unrelated remote change is not taken into the lease" '[ "$(cd "$WORK/fork" && git rev-parse origin/custom)" = "$PROMOTED" ]'
git --git-dir="$WORK/published.git" update-ref refs/heads/custom "$PROMOTED"

echo "T26 the guard runs on a resent stack before it goes to promotion"
(cd "$WORK/fork" && git checkout -q custom && git rm -q t24.txt && g commit -qm "fixup! custom(demo-d): t24" \
  && git checkout -q main)
BEFORE_DISPATCHES=$(dispatches)
ci_run SYNC_GUARD_ACCEPT="$WORK/accept.md" "$SYNC" --ci-verify
check "T26 a fixup that drops our feature → exit 5, not dispatched, the earlier acceptance file does not cover it" '[ "$RC" = 5 ] && printf "%s" "$OUT" | grep -q "demo-d" && [ "$(dispatches)" = "$BEFORE_DISPATCHES" ]'
printf 'demo-d: t24 removed on purpose (test)\n' >"$WORK/accept-d.md"
accept_lines >>"$WORK/accept-d.md"
ci_run SYNC_GUARD_ACCEPT="$WORK/accept-d.md" "$SYNC" --ci-verify
check "T26 explained → dispatched" '[ "$RC" = 0 ] && [ "$(dispatches)" -gt "$BEFORE_DISPATCHES" ]'
check "T26 the rollback target is the local head, not the published one" '[ "$(cut -d" " -f6 "$WORK/fork/.git/custom-sync/ci-run")" = "$(cd "$WORK/fork" && git rev-parse custom)" ]'
CUR=$(cd "$WORK/fork" && git rev-parse custom)
git --git-dir="$WORK/published.git" update-ref refs/heads/custom "$CUR"
(cd "$WORK/fork" && git update-ref refs/remotes/origin/custom "$CUR" && git checkout -q custom \
  && printf 'e\n' >t26.txt && git add t26.txt && g commit -qm "custom(demo-e): t26" -m "Custom-Feature: demo-e" \
  && git checkout -q main)
printf '%s\n' "$WORK/earlier-guard.md" >"$WORK/fork/.git/custom-sync/guard-blocked"
BEFORE_DISPATCHES=$(dispatches)
ci_run "$SYNC" --ci-verify
check "T26 an earlier unexplained guard finding still blocks a clean resend" '[ "$RC" = 5 ] && [ "$(dispatches)" = "$BEFORE_DISPATCHES" ]'
rm -f "$WORK/fork/.git/custom-sync/guard-blocked"

echo "T32–T33 guard fingerprints"
GUARD="$(cd "$(dirname "$SYNC")" && pwd)/sync-upstream-guard.mjs"
GR="$WORK/guard-repo"
g init -q -b main "$GR"
LONG=$(printf 'x%.0s' $(seq 1 170))
(cd "$GR" && printf 'base\n' >a.txt && g add . && g commit -qm base \
  && git checkout -q -b custom && printf '%s-one\n%s-two\n' "$LONG" "$LONG" >>a.txt \
  && g commit -qam "custom(long): two long lines" -m "Custom-Feature: long" \
  && git checkout -q -b tip1 main && printf 'base\n%s-two\n' "$LONG" >a.txt && g commit -qam "custom(long): two long lines" -m "Custom-Feature: long" \
  && git checkout -q -b tip2 main && printf 'base\n%s-one\n' "$LONG" >a.txt && g commit -qam "custom(long): two long lines" -m "Custom-Feature: long")
FP1=$(cd "$GR" && node "$GUARD" main custom main tip1 | sed -n 's/^Fingerprint: //p' || true)
FP2=$(cd "$GR" && node "$GUARD" main custom main tip2 | sed -n 's/^Fingerprint: //p' || true)
check "T32 two losses that read the same in the cut report get different fingerprints" '[ -n "$FP1" ] && [ -n "$FP2" ] && [ "$FP1" != "$FP2" ]'
printf 'no fingerprint here\n' >"$WORK/broken-guard.md"
printf '%s\n' "$WORK/broken-guard.md" >"$WORK/fork/.git/custom-sync/guard-blocked"
BEFORE_DISPATCHES=$(dispatches)
ci_run SYNC_GUARD_ACCEPT="$WORK/accept.md" "$SYNC" --ci-verify
check "T33 a pending guard log without a fingerprint is never accepted" '[ "$RC" = 5 ] && [ "$(dispatches)" = "$BEFORE_DISPATCHES" ] && printf "%s" "$OUT" | grep -q "нет отпечатка"'
rm -f "$WORK/fork/.git/custom-sync/guard-blocked"
printf '## Explain or restore: 1 lines, 0 commits\n\nFingerprint: 0123456789abcdef\n' >"$WORK/pending-guard.md"
printf '%s\n' "$WORK/pending-guard.md" >"$WORK/fork/.git/custom-sync/guard-blocked"
upstream_commit other.txt "ci-3" "upstream: before a clean rebase over a pending block"
BEFORE_DISPATCHES=$(dispatches)
ci_run SYNC_GUARD_ACCEPT="$WORK/accept.md" "$SYNC" --ci-verify
check "T34 a clean rebase does not clear an earlier unaccepted report" '[ "$RC" = 5 ] && [ "$(dispatches)" = "$BEFORE_DISPATCHES" ] && grep -q pending-guard "$WORK/fork/.git/custom-sync/guard-blocked"'
BEFORE=$(cd "$WORK/fork" && git rev-parse custom)
upstream_commit other.txt "ci-3u" "upstream: unattended over a pending block"
ci_run SYNC_GUARD_ACCEPT="$WORK/accept.md" "$SYNC" --ci-verify --unattended
check "T34 --unattended: refused for the pending report and local custom rolled back" '[ "$RC" = 5 ] && [ "$(cd "$WORK/fork" && git rev-parse custom)" = "$BEFORE" ] && [ "$(dispatches)" = "$BEFORE_DISPATCHES" ]'
printf 'guard-accept 0123456789abcdef\n' >>"$WORK/accept.md"
ci_run SYNC_GUARD_ACCEPT="$WORK/accept.md" "$SYNC" --ci-verify
check "T34 accepted by its fingerprint → dispatched" '[ "$RC" = 0 ] && [ "$(dispatches)" -gt "$BEFORE_DISPATCHES" ] && [ ! -f "$WORK/fork/.git/custom-sync/guard-blocked" ]'

echo "T38 SYNC_UPSTREAM pins the upstream commit"
PIN=$(git --git-dir="$WORK/upstream.git" rev-parse main)
(cd "$WORK/fork" && git checkout -q custom && printf 'fix\n' >t38.txt && git add t38.txt \
  && g commit -qm "custom(demo-f): a fix after a red run" -m "Custom-Feature: demo-f" && git checkout -q main)
upstream_commit other.txt "ci-4" "upstream: newer than the pin"
BEFORE_DISPATCHES=$(dispatches)
ci_run SYNC_UPSTREAM="$PIN" SYNC_GUARD_ACCEPT="$WORK/accept.md" "$SYNC" --ci-verify
check "T38 the fix is sent without the newer upstream" '[ "$RC" = 0 ] && [ "$(dispatches)" -gt "$BEFORE_DISPATCHES" ] && ! (cd "$WORK/fork" && git merge-base --is-ancestor "$(git --git-dir="$WORK/upstream.git" rev-parse main)" custom 2>/dev/null)'
PUB=$(git --git-dir="$WORK/published.git" rev-parse custom)
LATER=$(cd "$WORK/fork" && git commit-tree -p "$PUB" -m "merged on the fork" "$PUB^{tree}")
(cd "$WORK/fork" && git push -q origin "$LATER:refs/heads/custom" && git fetch -q origin)
BEFORE_DISPATCHES=$(dispatches)
ci_run SYNC_UPSTREAM="$PIN" SYNC_GUARD_ACCEPT="$WORK/accept.md" "$SYNC" --ci-verify
check "T37 --ci-verify: the fork's custom moved on → exit 5, named, nothing sent, no guard report left" '[ "$RC" = 5 ] && [ "$(dispatches)" = "$BEFORE_DISPATCHES" ] && printf "%s" "$OUT" | grep -q "merged on the fork" && [ ! -f "$WORK/fork/.git/custom-sync/guard-blocked" ]'
(cd "$WORK/fork" && git checkout -q custom && g merge -q --no-edit origin/custom && git checkout -q main)
ci_run SYNC_UPSTREAM="$PIN" SYNC_GUARD_ACCEPT="$WORK/accept.md" "$SYNC" --ci-verify
check "T37 merged in → sent" '[ "$RC" = 0 ] && [ "$(dispatches)" -gt "$BEFORE_DISPATCHES" ]'
ci_run SYNC_UPSTREAM=no-such-commit "$SYNC" --ci-verify
check "T38 an unknown commit → exit 3" '[ "$RC" = 3 ]'

echo "T27–T29 scheduled wrapper after the GitHub run"
mkdir -p "$WORK/gh-sched"
cat >"$WORK/gh-sched/gh" <<'STUB'
#!/usr/bin/env bash
# `run view`: GitHub's raw fields through the caller's own --jq filter; `run watch`: STUB_WATCH_RC.
if [ "$2" = view ]; then
  while [ $# -gt 0 ] && [ "$1" != --jq ]; do shift; done
  failed='{"status":"completed","conclusion":"failure"}'
  printf '%s' "${STUB_RUN_JSON:-$failed}" | jq -r "$2"
  exit $?
fi
[ -n "${STUB_TOUCH:-}" ] && sleep 1 && touch "$STUB_TOUCH"
exit ${STUB_WATCH_RC:-0}
STUB
chmod +x "$WORK/gh-sched/gh"
# The stub sync records a dispatch the way sync-upstream.sh does.
printf '#!/usr/bin/env bash\necho "stub sync $*"; mkdir -p .git/custom-sync; echo "## OK — stub" >.git/custom-sync/last-report.md; printf "%%s\\n" "$STUB_CI_RUN" >.git/custom-sync/ci-run; exit 0\n' \
  >"$S/scripts/sync-upstream.sh"
(cd "$S" && git checkout -q custom && g commit -qam "stub sync records a dispatch" \
  && printf 'c\n' >f.txt && g commit -qam candidate)
S_OLD=$(cd "$S" && git rev-parse custom~1)
S_NEW=$(cd "$S" && git rev-parse custom)
# The fork: its custom is still on the old head unless a test moves it.
g init -q --bare "$WORK/sched-fork.git"
(cd "$S" && git remote add origin "$WORK/sched-fork.git" && git push -q origin "$S_OLD:refs/heads/custom")
wrap_run() {
  set +e
  OUT=$(cd "$S" && PATH="$WORK/gh-sched:$WORK/bin:$PATH" SYNC_AGENT=0 SYNC_NO_NOTIFY=1 SYNC_UPSTREAM_CHECK= \
    SYNC_EVERY_DAYS=0 bash scripts/sync-upstream-scheduled.sh 2>&1)
  RC=$?
  set -e
}
# An unchanged file re-saved while the run is watched is not an edit.
STUB_TOUCH="$S/f.txt" STUB_WATCH_RC=1 STUB_CI_RUN="o/r 77 $S_NEW $S_OLD true $S_OLD" wrap_run
check "T27 red run → exit 2" '[ "$RC" = 2 ]'
check "T27 red run → local custom back on the pre-sync head" '[ "$(cd "$S" && git rev-parse custom)" = "$S_OLD" ]'
check "T27 the failed candidate is kept" '[ "$(cd "$S" && git rev-parse refs/custom-sync/failed/77)" = "$S_NEW" ]'
check "T27 report names the rollback" 'grep -q "откатан" "$S/.git/custom-sync/last-report.md"'
(cd "$S" && git reset -q --hard "$S_NEW")
MOVED=$(cd "$S" && printf 'd\n' >f.txt && g commit -qam "someone moved custom" && git rev-parse HEAD)
STUB_WATCH_RC=1 STUB_CI_RUN="o/r 78 $S_NEW $S_OLD true $S_OLD" wrap_run
check "T28 custom moved since the dispatch → left as is" '[ "$RC" = 2 ] && [ "$(cd "$S" && git rev-parse custom)" = "$MOVED" ]'
STUB_WATCH_RC=1 STUB_RUN_JSON='{"status":"completed","conclusion":"success"}' STUB_CI_RUN="o/r 83 $MOVED $S_OLD true $S_OLD" wrap_run
check "T30 watch failed but the run went green → green, no rollback" '[ "$RC" = 0 ] && [ "$(cd "$S" && git rev-parse custom)" = "$MOVED" ]'
STUB_WATCH_RC=1 STUB_RUN_JSON='{"status":"in_progress","conclusion":""}' STUB_CI_RUN="o/r 81 $MOVED $S_OLD true $S_OLD" wrap_run
check "T30 watch lost the run → exit 6, no rollback, no agent" '[ "$RC" = 6 ] && [ "$(cd "$S" && git rev-parse custom)" = "$MOVED" ] && grep -q "НЕ ДОЖДАЛСЯ" "$S/.git/custom-sync/last-report.md"'
# The wrapper runs on main here while custom is open in a linked worktree.
(cd "$S" && git checkout -q -B main && git worktree add -q "$WORK/sched-wt" custom)
STUB_WATCH_RC=1 STUB_CI_RUN="o/r 82 $MOVED $S_OLD true $S_OLD" wrap_run
check "T31 custom open in another worktree → not moved" '[ "$(cd "$S" && git rev-parse custom)" = "$MOVED" ] && grep -q "другом worktree" "$S/.git/custom-sync/last-report.md"'
git -C "$S" worktree remove "$WORK/sched-wt" && git -C "$S" checkout -q custom
(cd "$S" && git push -q -f origin "$MOVED:refs/heads/custom")
STUB_WATCH_RC=1 STUB_CI_RUN="o/r 84 $MOVED $S_OLD true $S_OLD" wrap_run
check "T35 a failed run whose stack the fork already has → not rolled back, not handed off" '[ "$RC" = 0 ] && [ "$(cd "$S" && git rev-parse custom)" = "$MOVED" ] && grep -q "уже на проверенном стеке" "$S/.git/custom-sync/last-report.md"'
(cd "$S" && git push -q -f origin "$S_OLD:refs/heads/custom")
(cd "$S" && git remote set-url origin "$WORK/no-such-fork.git")
STUB_WATCH_RC=1 STUB_CI_RUN="o/r 85 $MOVED $S_OLD true $S_OLD" wrap_run
check "T35 the fork cannot be checked → local custom left alone" '[ "$RC" = 2 ] && [ "$(cd "$S" && git rev-parse custom)" = "$MOVED" ]'
(cd "$S" && git remote set-url origin "$WORK/sched-fork.git")
STUB_WATCH_RC=0 STUB_CI_RUN="o/r 79 $MOVED $S_OLD false $S_OLD" wrap_run
check "T29 green check-only run → no claim of publication" '[ "$RC" = 0 ] && ! tail -1 "$S/.git/custom-sync/scheduled.log" | grep -q "опубликован" && tail -1 "$S/.git/custom-sync/scheduled.log" | grep -q "только проверка"'
STUB_WATCH_RC=0 STUB_CI_RUN="o/r 80 $MOVED $S_OLD true $S_OLD" wrap_run
check "T29 green promoting run → published" 'tail -1 "$S/.git/custom-sync/scheduled.log" | grep -q "опубликован в custom"'
check "T40 the wrapper turns upstream's checks off once promoted, a refusing gh fails nothing" '[ "$RC" = 0 ] && grep -q "Проверки upstream не выключены\|Проверки upstream: выключено" "$S/.git/custom-sync/scheduled.log"'

echo "T40 checks upstream brought"
mkdir -p "$WORK/gh-wf"
cat >"$WORK/gh-wf/gh" <<'STUB'
#!/usr/bin/env bash
case "$1 $2" in
  api*) [ "${STUB_LIST_RC:-0}" = 0 ] || exit 1
    filter=""; while [ $# -gt 0 ]; do [ "$1" = --jq ] && filter=$2; shift; done
    printf '%s' '{"workflows":[
      {"id":1,"state":"active","path":".github/workflows/sync-verify.yml"},
      {"id":2,"state":"active","path":".github/workflows/branch-check.yml"},
      {"id":3,"state":"active","path":".github/workflows/hourly-upstream.yml"},
      {"id":4,"state":"disabled_manually","path":".github/workflows/old-upstream.yml"},
      {"id":5,"state":"active","path":"dynamic/dependabot/dependabot-updates"},
      {"id":6,"state":"active","path":".github/workflows/wsl-upstream.yml"}]}' | jq -r "$filter" ;;
  "workflow disable") echo "$3 $5" >>"$WF_LOG"; exit "${STUB_OFF_RC:-0}" ;;
esac
STUB
chmod +x "$WORK/gh-wf/gh"
export WF_LOG="$WORK/wf.log"
wf_run() {
  set +e
  : >"$WF_LOG"
  OUT=$(cd "$S" && PATH="$WORK/gh-wf:$PATH" bash scripts/sync-upstream-workflows.sh o/r 2>&1)
  RC=$?
  set -e
}
wf_run
check "T40 only the new foreign checks go off, ours and built-in ones stay" '[ "$RC" = 0 ] && [ "$(cat "$WF_LOG")" = "$(printf "3 o/r\n6 o/r")" ] && printf "%s" "$OUT" | grep -q "выключено 2"'
STUB_OFF_RC=1 wf_run
check "T40 a refused switch-off is a line, not a failure" '[ "$RC" = 0 ] && printf "%s" "$OUT" | grep -q "Не выключилась проверка upstream: hourly-upstream.yml"'
STUB_LIST_RC=1 wf_run
check "T40 no list from GitHub → nothing touched, exit 0" '[ "$RC" = 0 ] && [ ! -s "$WF_LOG" ] && printf "%s" "$OUT" | grep -q "не выключены"'
KEPT=$(sed -n '/^KEEP="/,/^"/p' "$S/scripts/sync-upstream-workflows.sh" | grep '\.yml$')
check "T40 this checkout's own sync checks are on the keep list" 'printf "%s" "$KEPT" | grep -qx sync-verify.yml && printf "%s" "$KEPT" | grep -qx branch-check.yml'

echo
echo "passed: $PASS  failed: $FAIL"
[ "$FAIL" = 0 ]
