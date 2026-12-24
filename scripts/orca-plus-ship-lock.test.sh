#!/usr/bin/env bash
# macOS only. Exercise the real detach boundary in isolated checkouts. The fixture
# ends before review, backups, builds or any access to a running app.
set -euo pipefail
[ "$(uname -s)" = Darwin ] || exit 0
source_script=$(cd "$(dirname "$0")" && pwd)/orca-plus-ship.sh
root=$(mktemp -d)
export HOME="$root" TMPDIR="$root"
unset ORCA_BUILD_COMMIT ORCA_PLUS_SHIP_FINGERPRINT
trap 'touch "$root/release"; rm -rf "$root"' EXIT
for checkout in a b; do
  dir="$root/$checkout"
  git init -q "$dir"
  git -C "$dir" -c user.name=Test -c user.email=test@example.invalid commit -q --allow-empty -m fixture
  git -C "$dir" config orca.shipped "$(git -C "$dir" rev-parse HEAD)"
  # Why: the fixture repo lacks the real installed commit; its orca.shipped is the base here.
  sed -e '/^shipped_commits || true$/,$d' \
    -e 's|"$app/Contents/Resources/orca-local-build.json"|"/nonexistent/orca-local-build.json"|' \
    "$source_script" >"$dir/ship"
  ! grep -q '^run backup_profile$' "$dir/ship" || exit 1
  cat >>"$dir/ship" <<'FIXTURE'
if [ "$dry" = 0 ] && [ "$repo" = "$(cd "$HOME/a" && pwd -P)" ]; then
  echo "$$" >"$HOME/ready"
  for i in {1..200}; do
    [ -e "$HOME/release" ] && exit 0
    sleep 0.1
  done
  exit 1
fi
FIXTURE
  chmod +x "$dir/ship"
done
"$root/a/ship"
for i in {1..100}; do
  [ -s "$root/ready" ] && break
  sleep 0.1
done
test -s "$root/ready"
pgrep -f "^caffeinate -i -w $(cat "$root/ready")\$" >/dev/null || { echo "FAIL: the detached ship lets the Mac sleep" >&2; exit 1; }
for option in normal --detached --drop-shipped; do
  args=("$root/b/ship")
  [ "$option" = normal ] || args+=("$option")
  status=0
  "${args[@]}" >"$root/second" 2>&1 || status=$?
  test "$status" = 5
  grep -q 'cannot acquire the install lock' "$root/second"
done
"$root/b/ship" --dry-run
touch "$root/release"
for i in {1..100}; do
  if /usr/bin/lockf -k -s -t 0 "$root/.orca-plus-ship.lock" true; then
    break
  fi
  sleep 0.1
done
"$root/b/ship" --detached
echo "PASS: competing ships refused, dry run allowed, lock released, Mac kept awake"
