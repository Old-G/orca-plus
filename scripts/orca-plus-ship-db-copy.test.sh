#!/usr/bin/env bash
# The profile copy must finish while the app keeps writing to its database (22.12: it started over forever).
# Runs the real copy_databases, cut out of orca-plus-ship.sh or the script given as $1.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
source_script="${1:-$here/orca-plus-ship.sh}"
root=$(mktemp -d)
writer=""
copier=""
cleanup() {
  touch "$root/stop"
  [ -z "$copier" ] || { pkill -P "$copier" || true; kill "$copier" 2>/dev/null || true; }
  [ -z "$writer" ] || wait "$writer" 2>/dev/null || true
  rm -rf "$root"
}
trap cleanup EXIT

profile="$root/profile"
backup="$root/backup"
mkdir -p "$profile/nested dir" "$backup/profile"
sed -n '/^copy_databases() {$/,/^}$/p' "$source_script" >"$root/copy.sh"
grep -q '^copy_databases() {$' "$root/copy.sh"

db="$profile/agent-session-domain.db"
sqlite3 "$db" "PRAGMA journal_mode=WAL; CREATE TABLE big(x BLOB); CREATE TABLE a(n INTEGER); CREATE TABLE b(n INTEGER);
  WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i < 60000)
  INSERT INTO big SELECT randomblob(4000) FROM c;" >/dev/null
sqlite3 "$profile/nested dir/plain.sqlite" "CREATE TABLE t(n INTEGER); INSERT INTO t VALUES (7);"
echo "not a database" >"$profile/fake.db"

python3 - "$db" "$root/stop" <<'PY' &
import os, sqlite3, sys, time
db = sqlite3.connect(sys.argv[1], isolation_level=None, timeout=30)
n = 0
end = time.time() + 120
while not os.path.exists(sys.argv[2]) and time.time() < end:
    n += 1
    db.execute("BEGIN IMMEDIATE")
    db.execute("INSERT INTO a VALUES (?)", (n,))
    db.execute("INSERT INTO b VALUES (?)", (n,))
    db.execute("COMMIT")
    time.sleep(0.002)
PY
writer=$!
for _ in {1..100}; do
  [ "$(sqlite3 -cmd '.timeout 5000' "$db" 'SELECT count(*) FROM a')" -gt 0 ] && break
  sleep 0.05
done

(
  # shellcheck source=/dev/null
  . "$root/copy.sh"
  copy_databases
) &
copier=$!
for _ in {1..300}; do
  kill -0 "$copier" 2>/dev/null || break
  sleep 0.1
done
if kill -0 "$copier" 2>/dev/null; then
  echo "FAIL: the copy did not finish in 30 seconds while the database was written" >&2
  exit 1
fi
wait "$copier"
copier=""
kill -0 "$writer" 2>/dev/null || { echo "FAIL: the writer stopped, nothing was proven" >&2; exit 1; }

copy="$backup/profile/agent-session-domain.db"
test "$(sqlite3 "$copy" 'PRAGMA integrity_check')" = ok
test "$(sqlite3 "$copy" 'SELECT count(*) FROM big')" = 60000
test "$(sqlite3 "$copy" 'SELECT count(*) FROM a')" = "$(sqlite3 "$copy" 'SELECT count(*) FROM b')"
test ! -e "$copy-wal" || test ! -s "$copy-wal"
test "$(sqlite3 "$backup/profile/nested dir/plain.sqlite" 'SELECT n FROM t')" = 7
test "$(cat "$backup/profile/fake.db")" = "not a database"
echo "PASS: databases copied whole while written"
