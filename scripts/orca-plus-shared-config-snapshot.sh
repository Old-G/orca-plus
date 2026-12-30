#!/usr/bin/env bash
# Snapshots the agent configs Orca+ shares with a stock Orca, to prove a launch left them alone.
#
#   scripts/orca-plus-shared-config-snapshot.sh save  <dir>   copy + hash them into <dir>
#   scripts/orca-plus-shared-config-snapshot.sh check <dir>   exit 1 and show a diff if any changed
#
# Restore by copying back from <dir>/files.
set -euo pipefail

mode=${1:-}
dir=${2:-}
if [ -z "$mode" ] || [ -z "$dir" ]; then
  sed -n 2,7p "$0" >&2
  exit 2
fi

shared=(.claude/settings.json .codex/config.toml .codex/hooks.json .orca)
repo=$(cd "$(dirname "$0")/.." && pwd)
compare=$repo/scripts/orca-plus-shared-hooks-compare.ts
bun=$repo/node_modules/.bin/bun
[ -x "$bun" ] || bun=$(command -v bun || true)

own_scripts=$repo/scripts/orca-plus-own-hook-scripts.ts

own_hooks_only() { [ -n "$bun" ] && "$bun" --no-install "$compare" "$1" "$2"; }

hash_all() {
  (cd "$HOME" && for p in "${shared[@]}"; do
    [ -e "$p" ] && find "$p" -type f -print0 | xargs -0 shasum
  done) | sort -k2
}

case "$mode" in
  save)
    # Why only a warning: a prebuilt ship repairing an install must run even where the comparison cannot.
    if [ -f "$compare" ]; then
      probe=$(mktemp)
      echo '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"/bin/sh \"/x/agent-hooks/claude-hook.sh\""}]}]}}' >"$probe"
      started=0
      own_hooks_only "$probe" "$probe" || started=1
      rm -f "$probe"
      [ "$started" = 0 ] ||
        echo "orca-plus-shared-config-snapshot: WARNING: the hook comparison does not start — a rewritten hook will read as CHANGED" >&2
    fi
    mkdir -p "$dir/files"
    (cd "$HOME" && for p in "${shared[@]}"; do
      [ -e "$p" ] && rsync -aR "$p" "$dir/files/"
    done)
    hash_all >"$dir/shared.sha"
    echo "orca-plus-shared-config-snapshot: saved $(wc -l <"$dir/shared.sha" | tr -d ' ') files to $dir"
    ;;
  check)
    # Why: every Orca version rewrites its agent hook scripts at launch, so an upgrade changes them
    # legitimately; they count as intact while they still parse. It rewrites its own entries in the hook
    # configs too, and its approval scripts, which count only when they are what this version writes, byte
    # for byte: they decide what an agent may send. Everything else must be identical.
    regenerated='^\.orca/agent-hooks/[^/]*-hook\.sh$'
    own_only=" "
    for name in outgoing-gate.sh outgoing-sent.sh; do
      file=.orca/agent-hooks/$name
      [ -f "$HOME/$file" ] && [ ! -L "$HOME/$file" ] || continue
      ! cmp -s "$dir/files/$file" "$HOME/$file" || continue
      if [ -n "$bun" ] && "$bun" --no-install "$own_scripts" "$name" | cmp -s - "$HOME/$file"; then
        own_only="$own_only$file "
        echo "orca-plus-shared-config-snapshot: $file is what this version writes"
      fi
    done
    for file in .claude/settings.json .codex/hooks.json; do
      [ -f "$dir/files/$file" ] && [ -f "$HOME/$file" ] || continue
      ! cmp -s "$dir/files/$file" "$HOME/$file" || continue
      # No bun, or a file that is not JSON: the file stays in the diff below.
      if own_hooks_only "$dir/files/$file" "$HOME/$file"; then
        own_only="$own_only$file "
        echo "orca-plus-shared-config-snapshot: $file differs only in Orca+'s own hooks"
      fi
    done
    strip() {
      awk -v re="$regenerated" -v own="$own_only" \
        '{ path = $0; sub(/^[0-9a-f]+  /, "", path) } path !~ re && !index(own, " " path " ")'
    }
    if hash_all | strip | diff <(strip <"$dir/shared.sha") -; then
      broken=0
      while IFS= read -r path; do
        [ -n "$path" ] || continue
        if bash -n "$HOME/$path" 2>/dev/null; then
          echo "orca-plus-shared-config-snapshot: $path rewritten by the new version (parses)"
        else
          echo "orca-plus-shared-config-snapshot: $path rewritten and does not parse" >&2
          broken=1
        fi
      done < <(hash_all | diff "$dir/shared.sha" - | sed -n 's/^> [0-9a-f]*  //p' | grep -E "$regenerated" || true)
      [ "$broken" = 0 ] || exit 1
      echo "orca-plus-shared-config-snapshot: unchanged"
    else
      echo "orca-plus-shared-config-snapshot: CHANGED (backup in $dir/files)" >&2
      exit 1
    fi
    ;;
  *)
    echo "orca-plus-shared-config-snapshot: unknown mode $mode" >&2
    exit 2
    ;;
esac
