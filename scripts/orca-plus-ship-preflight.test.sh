#!/usr/bin/env bash
# macOS only. What stopped the 26.12 ship late: the pinned Rust is found or the build stops at once, an app packed
# without a Rust helper is refused, and after a rebase sync the refusal names the commits that are really gone.
# Runs the real functions, cut out of the scripts, on fakes in a temp folder.
set -euo pipefail
[ "$(uname -s)" = Darwin ] || exit 0
here=$(cd "$(dirname "$0")" && pwd)
# Why: from a git hook these point the fixture's git at the real repo.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }
cut_functions() {
  local source="$1" name
  shift
  for name in "$@"; do
    grep -q "^$name() {\$" "$source" || fail "no $name in $source"
    sed -n "/^$name() {\$/,/^}\$/p" "$source"
  done
}

cut_functions "$here/build-orca-plus-mac.sh" rust_is use_pinned_rust check_rust_helpers >"$root/build.sh"
cache="$root/home/.cache/orca-plus-rust"
mkdir -p "$root/work/native" "$root/path"
printf '[toolchain]\nchannel = "1.101.0"\n' >"$root/work/native/rust-toolchain.toml"
fake_rust() { # <dir> <rustc version> <cargo version>
  mkdir -p "$1"
  printf '#!/bin/sh\necho "rustc %s (abc 2026-01-01)"\n' "$2" >"$1/rustc"
  printf '#!/bin/sh\necho "cargo %s (abc 2026-01-01)"\n' "$3" >"$1/cargo"
  chmod +x "$1/rustc" "$1/cargo"
}
pick() {
  (cd "$root/work" && HOME="$root/home" PATH="$root/path:/usr/bin:/bin" arch=arm64 \
    bash -c "set -euo pipefail; . '$root/build.sh'; use_pinned_rust; command -v cargo") 2>&1
}
fake_rust "$root/path" 1.101.0 1.101.0
[ "$(pick | tail -1)" = "$root/path/cargo" ] || fail "the right Rust in PATH was not used"
for wrong in "1.100.1 1.100.1" "1.101.0 1.100.1" "1.101.01 1.101.01"; do
  # shellcheck disable=SC2086
  fake_rust "$root/path" $wrong
  rm -rf "$cache"
  if out=$(pick); then fail "built with rustc and cargo $wrong"; fi
  case "$out" in *"needs Rust 1.101.0"*"--prefix=\"\$C/1.101.0\""*) ;; *) fail "no install command: $out" ;; esac
  fake_rust "$cache/1.101.0/bin" 1.99.0 1.99.0
  ! pick >/dev/null || fail "trusted the cache folder's name"
  fake_rust "$cache/1.101.0/bin" 1.101.0 1.101.0
  [ "$(pick | tail -1)" = "$cache/1.101.0/bin/cargo" ] || fail "the cached Rust was not used"
done
# A rustup proxy without the toolchain would download it when asked for its version.
printf '#!/bin/sh\n[ "${RUSTUP_AUTO_INSTALL:-1}" = 0 ] || touch "%s"\nexit 1\n' "$root/downloaded" >"$root/path/rustc"
pick >/dev/null || fail "a rustup without the toolchain hid the cached Rust"
[ ! -e "$root/downloaded" ] || fail "the check let rustup download"

bin="$root/Orca Plus.app/Contents/Resources/bin"
mkdir -p "$bin"
helpers() { bash -c "set -euo pipefail; . '$root/build.sh'; check_rust_helpers '$root/Orca Plus.app'" 2>&1; }
printf '#!/bin/sh\necho ok\n' | tee "$bin/orca-terminal-host" >"$bin/orca-sidecar"
chmod +x "$bin"/*
helpers || fail "a complete app was refused"
rm "$bin/orca-sidecar"
if out=$(helpers); then fail "an app without the sidecar passed"; fi
case "$out" in *"orca-sidecar is missing"*) ;; *) fail "the missing helper is not named: $out" ;; esac

repo="$root/repo"
git init -q -b main "$repo"
save() { # <author second> <title> <text> <file>
  printf '%s\n' "$3" >>"$repo/$4"
  git -C "$repo" add -A
  GIT_AUTHOR_DATE="@$1 +0000" git -C "$repo" -c user.name=Test -c user.email=test@example.invalid commit -q -m "$2"
}
save 1000000001 base base file
git -C "$repo" checkout -q -b old
save 1000000002 same a a
save 1000000003 fix b b
save 1000000004 gone c c
save 1000000005 fix d d
since=$(git -C "$repo" rev-parse HEAD)
git -C "$repo" checkout -q main
save 1000000009 upstream u u
save 1000000002 same a a
save 1000000003 fix 'b after a conflict' b
# Another commit with the title of a lost one is not that commit.
save 1000000010 gone other other
{
  grep '^step() ' "$here/orca-plus-ship.sh"
  cut_functions "$here/orca-plus-ship.sh" dropped_by_content refuse_dropped_commits
} >"$root/ship.sh"
refuse() { # <drop_shipped>
  bash -c "set -euo pipefail; . '$root/ship.sh'; repo='$repo' app=/nonexistent dry=0 drop_shipped=$1
    ship_head=\$(git -C '$repo' rev-parse HEAD)
    installed_bundle_commit() { echo $since; }
    orca_plus_cli() { echo \"card: \$*\" >&2; }
    if ! refuse_dropped_commits; then exit 4; fi" 2>&1
}
status=0
out=$(refuse 0) || status=$?
[ "$status" = 4 ] || fail "a ship that drops commits was not stopped ($status): $out"
case "$out" in
  *"STOPPED"*"2 of 4 are in HEAD under new hashes (1 same patch-id, 1 same author"*"2 not found"*) ;;
  *) fail "wrong counts: $out" ;;
esac
[ "$(grep -c 'not found: ' <<<"$out")" = 2 ] && grep -q 'not found: .* gone$' <<<"$out" || fail "wrong list: $out"
out=$(refuse 1) || fail "--drop-shipped on the owner's word was refused"
case "$out" in *WARNING*"2 not found"*) ;; *) fail "the owner's override hides the counts: $out" ;; esac
# Everything carried over still needs the owner's word.
git -C "$repo" -c user.name=Test -c user.email=test@example.invalid cherry-pick "$since" "$since~1" >/dev/null
status=0
out=$(refuse 0) || status=$?
[ "$status" = 4 ] || fail "a full match by content let the ship through"
case "$out" in *"4 of 4 are in HEAD"*" 0 not found"*) ;; *) fail "wrong counts after the pick: $out" ;; esac
echo "PASS: pinned Rust picked or refused, missing helper refused, dropped commits named by content"
