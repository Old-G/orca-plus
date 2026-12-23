#!/usr/bin/env bash
# The profile copy must finish while the app keeps writing to its database (22.12: it started over forever).
# Runs the real orca-plus-profile-copy.mjs, or the script given as $1.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
source_script="${1:-$here/orca-plus-profile-copy.mjs}"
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
mkdir -p "$profile/nested dir" "$profile/Cache" "$backup"
echo cached >"$profile/Cache/data"
echo '{}' >"$profile/settings.json"
chmod 600 "$profile/settings.json"
ln -s settings.json "$profile/link"

db="$profile/agent-session-domain.db"
sqlite3 "$db" "PRAGMA journal_mode=WAL; CREATE TABLE big(x BLOB); CREATE TABLE a(n INTEGER); CREATE TABLE b(n INTEGER);
  WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i < 60000)
  INSERT INTO big SELECT randomblob(4000) FROM c;" >/dev/null
sqlite3 "$profile/nested dir/plain.sqlite" "CREATE TABLE t(n INTEGER); INSERT INTO t VALUES (7);"
echo "not a database" >"$profile/fake.db"
sqlite3 "$profile/locked.db" "CREATE TABLE t(n INTEGER, pad BLOB);
  WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i < 2000) INSERT INTO t SELECT 1, randomblob(2000) FROM c;"

python3 - "$db" "$root/stop" "$profile/locked.db" <<'PY' &
import os, sqlite3, sys, time
db = sqlite3.connect(sys.argv[1], isolation_level=None, timeout=30)
# Every row stays in the -wal, so a copy that misses the -wal has none of them.
db.execute("PRAGMA wal_autocheckpoint=0")
locked = sqlite3.connect(sys.argv[3], isolation_level=None)
locked.execute("PRAGMA cache_size=5")
locked.execute("BEGIN EXCLUSIVE")
locked.execute("UPDATE t SET n = 2, pad = randomblob(2000)")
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

node "$source_script" "$profile" "$backup/profile" >"$root/log" &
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
test "$(sqlite3 "$copy" 'SELECT count(*) FROM a')" -gt 0
test "$(sqlite3 "$copy" 'SELECT count(*) FROM a')" = "$(sqlite3 "$copy" 'SELECT count(*) FROM b')"
test ! -e "$copy-wal" || test ! -s "$copy-wal"
test "$(sqlite3 "$backup/profile/nested dir/plain.sqlite" 'SELECT n FROM t')" = 7
test "$(cat "$backup/profile/fake.db")" = "not a database"
test "$(stat -f %Lp "$backup/profile/settings.json")" = 600
test "$(readlink "$backup/profile/link")" = settings.json
test ! -e "$backup/profile/Cache"
# Locked past the timeout in the middle of a write: the plain copy needs the -journal to undo the half-written half.
test "$(sqlite3 "$backup/profile/locked.db" 'PRAGMA integrity_check; SELECT min(n), max(n), count(*) FROM t')" = $'ok\n1|1|2000'
# The log names the files that got only a plain copy, and no others.
test "$(grep -o '[^ ]*\.db\|[^ ]*\.sqlite' "$root/log" | sort | tr '\n' ' ')" = 'fake.db locked.db '
echo "PASS: databases copied whole while written"
