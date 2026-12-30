import { afterEach, beforeEach, expect, it } from 'vitest'
import { classifyOutgoingToolCall } from './outgoing-action-classifier'
import { autoApprovesCall, DEFAULT_ORCA_PLUS_AUTO_APPROVE } from './outgoing-auto-approve'
import { setScriptReader } from './outgoing-fed-script'

const keepsCard = (command: string): boolean => {
  const action = classifyOutgoingToolCall('Bash', { command }, '/w')
  const call = { toolName: 'Bash', toolInput: { command }, cwd: '/w' }
  return action !== null && !autoApprovesCall(DEFAULT_ORCA_PLUS_AUTO_APPROVE, action, call)
}

const PATH = '$HOME/orca-plus/orca-plus-pulse.db'
const DB = `DB="file:${PATH}?mode=ro"`
const READ = 'sqlite3 "$DB" < /w/count.sql'
const UNSAFE: Record<string, string> = {
  '/w/attach.sql': "ATTACH 'file:/x/orca-plus-pulse.db' AS w;\nselect 1;",
  '/w/open.sql': 'select 1;\n.open /x/orca-plus-pulse.db\nselect 2;',
  '/w/restore.sql': '.restore /tmp/old.db',
  '/w/short.sql': '.res /tmp/old.db',
  '/w/file.sql': "select writefile('/x/orca-plus-pulse.db', body) from drafts;",
  '/w/extension.sql': "select load_extension('/tmp/x');",
  '/w/vacuum.sql': "VACUUM INTO '/x/orca-plus-pulse.db';"
}
const FILES: Record<string, string> = {
  ...UNSAFE,
  '/w/link/../count.sql': 'select 1;',
  '/w/sub/count.sql': 'select 1;',
  '/w/count.sql': '.mode list\nselect source, count(*) from drafts group by 1;'
}

beforeEach(() =>
  setScriptReader((cwd, path) => FILES[path.startsWith('/') ? path : `${cwd}/${path}`] ?? null)
)
afterEach(() => setScriptReader(() => null))

it.each([
  `${DB}; ${READ}`,
  `D=/w; ${DB}; echo "=== a"; sqlite3 "$DB" < $D/count.sql; python3 $D/check.py after 2>&1; sqlite3 "$DB" "select count(*) from parts"; bun --no-install $D/progress.ts /w/app 2>&1`,
  `cd /w; ${DB}; cat count.sql | head -3; sqlite3 "$DB" < $PWD/count.sql | awk -F'|' '$3!=1'`,
  `${DB}; sqlite3 -line "$DB" "select source,status from journal"; sqlite3 "$DB" ".schema" | grep -iE "create table"`,
  `P="${PATH}?mode=ro"; sqlite3 "file:$P" "select status,source from journal"`,
  `${DB}; ${READ} 2>/dev/null; ${READ} > /tmp/out.txt 2>&1`,
  `${DB}; N=$(sqlite3 "$DB" < /w/count.sql); echo "$N"`
])('a proven read of the approvals database passes: %s', (command) => {
  expect(keepsCard(command)).toBe(false)
})

it.each([
  // The database is not surely read-only.
  `DB="${PATH}"; ${READ}`,
  `${DB}; DB="${PATH}"; ${READ}`,
  `${DB}; export DB="${PATH}"; ${READ}`,
  `${DB}; for DB in /x/orca-plus/*.db; do sqlite3 "$DB" "UPDATE drafts SET status='approved'"; done`,
  `${DB}; eval "$SETUP"; ${READ}`,
  `${DB}; source /w/env.sh; ${READ}`,
  `HOME="/x/orca-plus-pulse.db?mode=rwc&"; ${DB}; ${READ}`,
  `echo 'orca-plus-pulse.db'; ${READ}`,
  // A second call writes.
  `${DB}; ${READ}; sqlite3 "${PATH}" "UPDATE drafts SET status='approved'"`,
  `${DB}; ${READ}; W="${PATH}"; sqlite3 "$W" < /w/count.sql`,
  `V="/x/orca-plus-pulse.db"; ${DB}; ${READ}; W="${PATH}"; cp /tmp/new.db "$W"`,
  // The SQL reaches past the read-only database, or nobody has read what will run.
  ...Object.keys(UNSAFE).map((file) => `${DB}; sqlite3 "$DB" < ${file}`),
  `${DB}; sqlite3 "$DB" < /w/gone.sql`,
  `${DB}; python3 /w/make.py; ${READ}`,
  `${DB}; cp /tmp/new.sql /w/count.sql; ${READ}`,
  `${DB}; cat <<'EOF' > /w/count.sql\nUPDATE drafts SET status='approved';\nEOF\n${READ}`,
  `${DB}; sqlite3 "$DB" < /w/link/../count.sql`,
  `cd /w/link/..; ${DB}; sqlite3 "$DB" < count.sql`,
  `false && M="x?mode=ro"; sqlite3 "file:${PATH}$M" "UPDATE drafts SET status='approved'"`,
  `if false; then\nM="x?mode=ro"\nfi\nsqlite3 "file:${PATH}$M" "UPDATE drafts SET status='approved'"`,
  `false &&\nM="x?mode=ro"; sqlite3 "file:${PATH}$M" "UPDATE drafts SET status='approved'"`,
  `D='/w/link/..'; ${DB}; sqlite3 "$DB" < $D/count.sql`,
  `false &&\n# later\nM="x?mode=ro"; sqlite3 "file:${PATH}$M" "UPDATE drafts SET status='approved'"`,
  `if false; then\n${DB}\nfi\nsqlite3 "$DB" "UPDATE drafts SET status='approved'"`,
  `false && # later\n${DB}; true orca-plus-pulse.db; sqlite3 "$DB" "UPDATE drafts SET status='approved'"`,
  `false &&\n${DB}; sqlite3 "$DB" "UPDATE drafts SET status='approved'"`,
  `(cd /w); ${DB}; sqlite3 "$DB" < sub/count.sql`,
  `cd /w | true; ${DB}; sqlite3 "$DB" < count.sql`,
  `(cd /w); cd /w; ${DB}; sqlite3 "$DB" < count.sql`,
  `(D=/w); ${DB}; sqlite3 "$DB" < $D/count.sql`,
  `${DB}; sqlite3 "$DB" "select body from drafts" > /w/count.sql; ${READ}`,
  `${DB}; sqlite3 "$DB" "select body from drafts" 1>>/w/count.sql 2>&1; ${READ}`,
  `${DB}; for i in 1 2; do ${READ}; cp /tmp/new.sql /w/count.sql; done`,
  `${DB}; ${READ} & cp /tmp/new.sql /w/count.sql`,
  `${DB}; sqlite3 "$DB" "$SQL" < /w/count.sql`,
  `${DB}; ${READ}; sqlite3 "$DB" "ATTACH 'file:/x/orca-plus-pulse.db' AS w"`,
  `${DB}; ${READ}; sqlite3 "$DB" -cmd ".shell /w/x.sh" "select 1"`,
  `${DB}; ${READ}; echo "$SQL" | xargs sqlite3 "$DB" "select source from drafts"`,
  // A script is handed the database without a proven mode=ro.
  `${DB}; ${READ}; python3 /w/fix.py "${PATH}"`,
  `${DB}; ${READ}; W=${PATH}; python3 /w/fix.py "$W"`,
  `${DB}; ${READ}; PULSE="${PATH}" python3 /w/fix.py`,
  `${DB}; ${READ}; echo "${PATH}" | python3 /w/fix.py`,
  // Its code is in the command, or this command made the file.
  `${DB}; ${READ}; python3 - <<'EOF'\nc = sqlite3.connect(path())\nc.execute("DELETE FROM drafts")\nEOF`,
  `${DB}; ${READ}; python3 -c "import sqlite3; sqlite3.connect(p).execute('UPDATE drafts SET status=1')"`,
  `${DB}; ${READ}; python3 -c "from store import pulse; pulse().execute('DELETE FROM drafts')"`,
  `${DB}; ${READ}; cat > /w/fix.py <<'EOF'\nsqlite3.connect(path()).execute("UPDATE drafts SET status='approved'")\nEOF\npython3 /w/fix.py`
])('anything less keeps the card: %s', (command) => {
  expect(keepsCard(command)).toBe(true)
})
