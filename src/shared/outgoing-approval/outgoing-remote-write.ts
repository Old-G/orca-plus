// Custom build (prod-write, owner 13.12): what a server write looks like in shell text — global CLI
// options before a subcommand, a schema migration, and a SQL data or schema change.

// Why (Codex 14.12): global options, some with a value, can precede a subcommand —
// `flask --app app db upgrade`, `knex --knexfile k.js migrate:latest`, `kubectl -n prod exec`.
// One shell word: quoted, escaped and bare pieces glued together (`"$HOME"/.kube/config`,
// `Kube\ Config/prod.yaml`) — the shell passes them as one argument (Codex 14.12, round 5).
// Inside double quotes `\"` stays in the word (`--app=myapp:"create_app(\"prod\")"`); single quotes have no escapes.
const CLI_WORD_PIECE = String.raw`(?:"(?:[^"\\]|\\.)*"|'[^']*'|\\.|[^\s'"\\])`
// Why a value never starts with an optional quote and a dash: such a word is the next option, and a word
// that could be either backtracks exponentially.
const CLI_VALUE = String.raw`(?!["']?-|[;&|])${CLI_WORD_PIECE}+`
// Why pieces never overlap (Codex 14.12): each starts with its own character (`"`, `'`, `\` or a bare
// one), so a word splits only one way; overlapping branches backtrack exponentially.
// Why a quoted head (Codex 14.12, round 6): the shell drops the quotes of `'--knexfile=a b/k.js'` or
// `"--kubeconfig" "a b"`, so an option is any word whose text starts with a dash.
const CLI_OPTION_HEAD = String.raw`(?:-[^\s=]+(?:=${CLI_WORD_PIECE}*)?|"-(?:[^"\\]|\\.)*"${CLI_WORD_PIECE}*|'-[^']*'${CLI_WORD_PIECE}*)`
export const CLI_OPTIONS = String.raw`(?:${CLI_OPTION_HEAD}(?:\s+${CLI_VALUE})?\s+)*`

// Custom build (prod-write, owner 13.12): a migration, a data or schema change, or an edit of the
// server's .env, run on a server — over ssh, in a container there, or by a client to a remote database.
// Reads (SELECT, logs, inspect, `alembic current`) stay free. The owner's remote_no_approve list covers
// cleanups only, so it does not excuse these.
// Why a version (Codex 15.12): `npx sequelize-cli@6.6.2`, `pnpm dlx prisma@latest` run the same CLI,
// and so does a quoted spec (`npx "sequelize-cli@6"`) — the closing quote may end the word.
const PKG_VERSION = String.raw`(?:@[\w.~^*+<>=-]+)?(?:\\?["'])?`
const SEQUELIZE_CLI = String.raw`sequelize(?:-cli)?${PKG_VERSION}`
// Why any such word: a project names its task as it likes (`npm run db:migrate:prod`).
const MIGRATION_TASK = String.raw`\b(?:npm|pnpm|yarn|bun|make)\s[^\n;|&]{0,200}?migrat`
// Why sequelize (owner 14.12): Node apps migrate with sequelize-cli as often as with knex; its
// `db:migrate:status` only reads, so a write name must not run on into another `:` part.
export const SCHEMA_MIGRATION = new RegExp(
  String.raw`\balembic\b[^\n;|&]*?\s(?:upgrade|downgrade|stamp)\b|\b(?:manage\.py|django-admin)\s+${CLI_OPTIONS}migrate\b|\bflask\s+${CLI_OPTIONS}db\s+(?:upgrade|downgrade|stamp)\b|\bprisma${PKG_VERSION}\s+${CLI_OPTIONS}(?:migrate\s+(?:deploy|reset|dev)|db\s+push)\b|\b(?:rake|rails)\s+${CLI_OPTIONS}db:(?:migrate|rollback|reset|drop|schema:load|seed)\b|\bknex${PKG_VERSION}\s+${CLI_OPTIONS}migrate:(?:latest|up|down|rollback)\b|\b${SEQUELIZE_CLI}\s+${CLI_OPTIONS}db:(?:migrate(?::undo(?::all)?)?|seed(?::all|:undo(?::all)?)?|drop|create)(?![\w:-])|${MIGRATION_TASK}`,
  'i'
)
// Why (Codex 15.12): `sequelize-cli db:migrate --url postgres://db.prod/app` runs here but writes to that
// server. A loopback URL is a local database; a variable or anything unparsable cannot be judged, so it holds.
// Why the call's own shell words (Codex 15.12, rounds 2–3): a `;` inside a quoted URL splits nothing, the
// shell drops the quotes of `"--url=…"`, and another command's `--url` says nothing about this one.
// Words the reader cannot be sure of hold whenever the text after the call names a migration and a URL.
const MIGRATION_NAME =
  /db:(?:migrate(?::undo(?::all)?)?|seed(?::all|:undo(?::all)?)?|drop|create)(?![\w:-])/
/**
 * Why (Codex 15.12, rounds 4–5): the words of one call as the shell joins them — bare and quoted pieces
 * of a word are one word (`--url="…"`), `\&` is a letter, a `>`/`<` ends a word — up to the first
 * unquoted, unescaped `;`, `&`, `|`, `)` or newline. Null when a quote stays open or a `$(`/backquote runs.
 */
function callWords(text: string, from: number): string[] | null {
  const words: string[] = []
  let word: string | null = null
  const flush = (): void => {
    if (word !== null) {
      words.push(word)
      word = null
    }
  }
  for (let i = from; i < text.length; i++) {
    const ch = text[i]
    if (ch === "'" || ch === '"') {
      const quote = ch
      let body = ''
      for (i++; i < text.length && text[i] !== quote; i++) {
        if (quote === '"' && text[i] === '\\' && /["\\$`]/.test(text[i + 1] ?? '')) {
          i++
        }
        body += text[i]
      }
      if (i >= text.length || /`|\$\(/.test(body)) {
        return null
      }
      word = (word ?? '') + body
    } else if (ch === '\\') {
      i++
      if (text[i] !== '\n') {
        word = (word ?? '') + (text[i] ?? '')
      }
    } else if (ch === '`' || (ch === '$' && text[i + 1] === '(')) {
      return null
    } else if (ch === '&' && (/[<>]/.test(text[i - 1] ?? '') || text[i + 1] === '>')) {
      // A redirection (`2>&1`, `&>log`), not the end of the call.
      flush()
    } else if (/[;&|)\n]/.test(ch) || (ch === '#' && word === null)) {
      break
    } else if (/[\s<>]/.test(ch)) {
      flush()
    } else {
      word = (word ?? '') + ch
    }
  }
  flush()
  return words
}

/** A sequelize migration, started at `at`, given a `--url` to a database that is not on this machine. */
function migratesRemoteDbUrl(_segment: string, command: string, _cwd: unknown, at = 0): boolean {
  const from = at + (/[;&|\n({$]/.test(command[at] ?? '') ? 1 : 0)
  // Why (Codex 15.12, round 5): the call's end is hard to find (`>|`, a `)`, a wrapping `bash -c "…"`), so
  // the text after `sequelize` is judged whole, with quotes and backslashes dropped: a migration name and
  // a `--url` anywhere in it. Only a call the word reader joins cleanly, whose every `--url` it has seen,
  // may pass on a loopback URL; any doubt holds.
  const plain = command.slice(from).replace(/["'\\]/g, '')
  if (!MIGRATION_NAME.test(plain) || !/--url/.test(plain)) {
    return false
  }
  const words = callWords(command, from)
  if (!words) {
    return true
  }
  const urls = words.flatMap((word, i) =>
    word === '--url' ? [words[i + 1] ?? ''] : word.startsWith('--url=') ? [word.slice(6)] : []
  )
  return (
    urls.length !== (plain.match(/--url/g) ?? []).length ||
    urls.some((url) => !isLoopbackDbUrl(url))
  )
}

const LOOPBACK_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|::1)$/i
function isLoopbackDbUrl(word: string): boolean {
  if (/[$`\\'"]/.test(word)) {
    return false
  }
  try {
    return LOOPBACK_HOST.test(new URL(word).hostname)
  } catch {
    return false
  }
}
// A sequelize call as a command word; the start is the shell rules' START.
export const REMOTE_DB_URL_RULE = {
  service: 'remote',
  operation: 'write to a server database or config',
  hold: 'prod' as const,
  pattern: new RegExp(String.raw`(?:^|[\s;&|(\x60{"'/]|\$\()${SEQUELIZE_CLI}[\s<>]`),
  holds: migratesRemoteDbUrl
}
// Why MySQL modifiers (Codex 14.12): `INSERT IGNORE INTO`, `INSERT t PARTITION (p0) VALUES` and the
// multi-table `DELETE t1 FROM t1 JOIN t2` write as surely as the plain forms.
// Why `UPDATE <name> SET … =` and not a bare UPDATE: `apt update` and `SELECT … FOR UPDATE` are no
// writes. Line breaks inside the statement count as spaces (Codex 13.12); a shell `set -e` on a later
// line is no SET clause, and an assignment needs its `=`.
// Why object lists and modifiers (Codex 14.12, round 6): MySQL's `CREATE DEFINER=… SQL SECURITY … VIEW`,
// `DROP PROCEDURE`, `LOAD DATA`, `SET GLOBAL` and `RENAME TABLE` change a server as surely as a table.
const SQL_OBJECT = String.raw`(?:TABLE|DATABASE|SCHEMA|ROLE|USER|SEQUENCE|INDEX|VIEW|MATERIALIZED|TYPE|FUNCTION|PROCEDURE|ROUTINE|TRIGGER|EVENT|EXTENSION|POLICY|RULE|DOMAIN|AGGREGATE|OPERATOR|COLLATION|CONVERSION|LANGUAGE|STATISTICS|PUBLICATION|SUBSCRIPTION|SERVER|FOREIGN|TABLESPACE|LOGFILE|SYNONYM|PACKAGE|SPATIAL|FULLTEXT)`
const SQL_CREATE_MODIFIER = String.raw`(?:OR\s+REPLACE|DEFINER\s*=\s*\S+|SQL\s+SECURITY\s+\w+|ALGORITHM\s*=\s*\w+|TEMP(?:ORARY)?|UNLOGGED|GLOBAL|LOCAL|UNIQUE|RECURSIVE|TRUSTED|PROCEDURAL|ONLINE|OFFLINE|UNDO|EXTERNAL)`
// Why `INSERT <name> TABLE|WITH` (Codex 14.12, round 6): MySQL drops INTO before a table copy or a CTE too.
const SQL_WRITE = new RegExp(
  String.raw`\bUPDATE\s[^;&|]*?\bSET\b(?!\s*[-+][a-zA-Z])(?:--[^\n]*\n|[^;&|])*?=|\b(?:(?:INSERT|REPLACE)\s+(?:(?:LOW_PRIORITY|DELAYED|HIGH_PRIORITY|IGNORE)\s+)*(?:INTO\s+)?(?:\x60[^\x60]*\x60|[\w.])+(?:\s+PARTITION\s*\([^)]*\))?(?:\s*\(|\s+(?:VALUES?|SET|SELECT|TABLE|WITH)\b)|INSERT\s+(?:(?:LOW_PRIORITY|DELAYED|HIGH_PRIORITY|IGNORE)\s+)*INTO|(?:REPLACE|UPSERT)\s+(?:(?:LOW_PRIORITY|DELAYED)\s+)*INTO|DELETE\s+(?:(?:LOW_PRIORITY|QUICK|IGNORE)\s+)*(?:(?:\x60[^\x60]*\x60|[\w.*])+(?:\s*,\s*(?:\x60[^\x60]*\x60|[\w.*])+)*\s+)?FROM|MERGE\s+INTO|TRUNCATE|ALTER\s+(?:${SQL_OBJECT}|SYSTEM|INSTANCE)|DROP\s+(?:TEMPORARY\s+)?(?:${SQL_OBJECT}|COLUMN|CONSTRAINT|OWNED)|CREATE\s+(?:${SQL_CREATE_MODIFIER}\s+)*${SQL_OBJECT}|RENAME\s+(?:TABLE|USER)|LOAD\s+(?:DATA|XML)|SET\s+(?:@@)?(?:GLOBAL|PERSIST|PERSIST_ONLY)\b|SET\s+PASSWORD|GRANT\s|REVOKE\s|COPY\s+[\w."]+\s*(?:\([^)]*\)\s*)?FROM|REINDEX|VACUUM\s+FULL|CLUSTER\s)\b|\.(?:insert_?(?:one|many)|update_?(?:one|many)|replace_?one|delete_?(?:one|many)|bulk_?write)\s*\(`,
  'i'
)
// Why (Codex 14.12, round 6): a block comment can sit between any two words — `INSERT /* fix */ INTO`.
// MySQL runs the text of `/*! … */` and `/*!50000 … */`, so that text stays and is matched too.
const SQL_COMMENT = /\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\//g
export function writesSql(text: string): boolean {
  const visible = text.replace(SQL_COMMENT, (comment) =>
    comment.startsWith('/*!') ? ` ${comment.slice(3, -2).replace(/^\d*/, '')} ` : ' '
  )
  // Why the raw text too (Codex 14.12, round 7): `/*` inside a quoted value is no comment, and MariaDB
  // runs `/*M! … */`; stripping must only ever add a match.
  return SQL_WRITE.test(text) || SQL_WRITE.test(visible)
}
