// Custom build (outgoing-approval): when a shell call deletes or writes on a server. The wide reading
// (`holds…`) decides what the journal keeps; the short one below it, what nobody can take back.
import { isWithin, textsApart } from './outgoing-own-text'
import { goesOnlyToOwnHosts, sendsToServer } from './outgoing-remote-own-rules'
import { isExplicitSqlRead, writesFiles, writesRemoteEnv } from './outgoing-remote-read'
import { namesOtherEngine, serverText, SSH_WORD } from './outgoing-remote-scope'
import { CLI_OPTIONS, SCHEMA_MIGRATION, writesSql } from './outgoing-remote-write'
import { keysOf } from './outgoing-shell-words'

// Why: a command word starts the text or follows a separator, a subshell, whitespace, a quote
// (`bash -c "git push"`) or a path (`/usr/bin/ssh`).
export const START = String.raw`(?:^|[\s;&|(\x60{"'/]|\$\()`
// Why kubectl exec (Codex 14.12): a command run in a cluster pod runs on a server too — and so does one
// handed to a new pod (`kubectl run … -- cmd`, `kubectl create job … -- cmd`, round 6).
export const REMOTE_CALL = new RegExp(
  String.raw`${START}(?:${SSH_WORD}|psql|mysql|mariadb|mongosh?|redis-cli|pg_restore|mongorestore|dropdb|dropuser|kubectl\s+${CLI_OPTIONS}(?:exec|run|debug|create\s+${CLI_OPTIONS}(?:job|cronjob|deployment|deploy)))\s`
)

// Why: run on another machine or database, these cannot be taken back.
const REMOTE_DESTRUCTION =
  /\brm\s+(?:--?[\w-]+\s+)*?(?:-[a-z]*[rf]|--recursive|--force)|\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE|DELETE\s+FROM)\b|\b(?:docker|podman(?:-remote)?|nerdctl)\s+(?:volume\s+rm|system\s+prune|(?:container\s+)?rm\s+(?:--?[\w-]+\s+)*?(?:-[a-z]*f|--force))\b|\bdropDatabase\s*\(/i
// What a database client drops or overwrites without a word of SQL.
const DROPS_DATA =
  /\bdropDatabase\s*\(|\b(?:pg_restore|mongorestore|dropdb|dropuser)\b|\bflush(?:all|db)\b|\bredis-cli\b[^\n;|&]*\s(?:(?:get)?del|unlink|(?:get|m)?set(?:ex|nx|range)?|getex|append|(?:in|de)cr\w*|p?expire\w*|rename(?:nx)?|restore|[lr](?:push|pop)x?|l(?:rem|set|trim|insert|move)|[sz](?:add|rem\w*|pop\w*|move)|h(?:m?set(?:nx)?|del|incrby\w*)|x(?:add|del|trim)|eval\w*|shutdown|swapdb)\b/i
const MONGO = /\bmongo(?:sh)?\b/
const MONGO_WRITE = /\.(?:drop\w*|remove|save|insert|renameCollection)\s*\(/

// Custom build (gate-narrow, owner 17.10): an ssh control call runs nothing on the server.
// Why: only when nothing follows the host — `ssh -O check host <command>` must not pass a command.
const SSH_CONTROL =
  /^(?:\S*\/)?ssh\s+(?:(?:-[oFiSpl]\s+\S+|-\S+)\s+)*-O\s*(?:check|exit|stop|cancel)\s+[\w.@-]+$/
const DB_CLIENT =
  /^(?:\S*\/)?(?:psql|mysql|mariadb|mongosh?|redis-cli|pg_restore|mongorestore|dropdb|dropuser)\s/
const DB_HOST = /(?:\s-h\s*|--host[=\s]+)['"]?([^\s'"]+)/gi
// Why: a URI, a conninfo string or a variable can name another server that -h does not override.
const DB_OTHER_TARGET = /:\/\/|(?<![-\w])(?:host|hostaddr|service)\s*=|[$`]/i
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
const SSH_ANYWHERE = /(?:^|[\s/;&|(\x60{"'])ssh\s/

/** The command names exactly one host, a loopback one, and nothing else that could pick a server. */
function onlyLoopbackDb(segment: string): boolean {
  const hosts = [...segment.matchAll(DB_HOST)].map((match) => match[1] ?? '')
  return (
    hosts.length === 1 && LOOPBACK.has(hosts[0].toLowerCase()) && !DB_OTHER_TARGET.test(segment)
  )
}

/** The call runs something on a server: not an ssh control call, nor a client of a database here. */
function runsOnServer(segment: string, command: string): boolean {
  const call = segment.trim().replace(/^[\s;&|(\x60{"']+/, '')
  return (
    !SSH_CONTROL.test(call) &&
    !(DB_CLIENT.test(call) && onlyLoopbackDb(call) && !SSH_ANYWHERE.test(command))
  )
}

export function holdsRemoteDestruction(segment: string, command: string): boolean {
  return (
    runsOnServer(segment, command) &&
    REMOTE_DESTRUCTION.test(command) &&
    !isExplicitSqlRead(command)
  )
}

/** A write lands on a server: an ssh call, or a database client that names a non-loopback host. */
export function holdsRemoteWrite(segment: string, command: string, raw: string): boolean {
  if (!runsOnServer(segment, command) || isExplicitSqlRead(command)) {
    return false
  }
  return (
    SCHEMA_MIGRATION.test(command) ||
    writesSql(command) ||
    // Why from the first server call on: a local `.env` read into a temp file before it is no server edit.
    writesRemoteEnv(command.slice(Math.max(0, command.search(REMOTE_CALL))), raw)
  )
}

/** Any call of the command runs on a server. */
export function callsServer(shell: string): boolean {
  return (
    namesOtherEngine(shell) ||
    [...shell.matchAll(new RegExp(REMOTE_CALL.source, 'g'))].some(({ index }) =>
      runsOnServer(/^[\s\S][^\n;|&]*/.exec(shell.slice(index))?.[0] ?? '', shell)
    )
  )
}

// Why only beside a search (review r2, 22.12): a list of clients always left one out, and
// `grep "INSERT INTO" src/` names SQL and runs none.
const SEARCHES = /\b(?:[ef]?grep|rg)\s/
const RUNS_SQL =
  /\b(?:psql|mysql|mariadb|sqlite3|mongo(?:sh)?|redis-cli|clickhouse(?:-client)?|cqlsh|sqlcmd|dbshell)\b|\bwp\s+db\b|\.(?:execute\w*|exec|fetch\w*|query|raw|run|unsafe|(?:insert|update|delete|replace|bulk)_?\w*)\s*\(/i

const SQL_CLIENT = String.raw`\b(?:psql|mysql|mariadb|sqlite3|mongosh?|redis-cli|clickhouse(?:-client)?|cqlsh|sqlcmd)\b`
// What a client runs from a file: its text is judged only when this command writes that file too.
const SQL_FILE = new RegExp(
  String.raw`${SQL_CLIENT}(?:(?:(?!\b(?:select|SELECT)\b)[^\n;|&])*?<(?!<)\s*|[^\n;|&]*?(?:\$\(cat\s+|\s(?:-\w*f|--file)[=\s]+|\\i\s+|\.(?:read|restore|import)\s+))['"]?([^\s'";|&)<>]+)`,
  'g'
)
// Why these clients alone: to any other, `source` is a column.
const SQL_SOURCE =
  /\b(?:mysql|mariadb|cqlsh)\b[^\n;|&]*?[\s'"](?:source|SOURCE)\s+['"]?([^\s'";|&)<>]+)/g
// What a pipe feeds a client is read only from an echo or a heredoc; a client that has its own statement
// or a filter that names one (`| grep mysql`) reads no SQL there.
const SQL_PIPE = new RegExp(
  String.raw`\|(?!\|)\s*(?!(?:[efz]?grep|rg|head|tail|awk|sed|sort|wc|cut|tr|jq|less|cat|tee|xargs|while)\b)[^\n;|&]*${SQL_CLIENT}(?![^\n;|&]*\s(?:-\w*[ce]|--(?:command|execute|eval))[=\s])`,
  'g'
)

// A statement the text does not show: `-c "$(python3 fix.py)"`, `-e "$SQL"` with SQL set from elsewhere.
const SQL_HIDDEN = new RegExp(
  String.raw`${SQL_CLIENT}[^\n;|&]*?\s(?:-\w*[ce]|--(?:command|execute|eval))[=\s]+\\?["']?\\?\$(?:\((?!cat\s|<)|\{?(\w+))`,
  'g'
)

/** The step a pipe reads from, its quoted words aside: the `;` of `echo "a; b"` ends no step. */
function stepBefore(shell: string, pipe: number): string {
  const steps = shell.slice(0, pipe).replace(/"[^"]*"|'[^']*'/g, '""')
  return steps.split(/[\n;&|]/).at(-1) ?? ''
}

/** A database client runs a file or a pipe whose text this command does not show. */
export function runsUnseenSql(command: string): boolean {
  // Why: the `|` of `psql -F'|' -f fix.sql` ends no call.
  const shell = command.replace(/(['"])[|;&]+\1/g, '')
  if (
    [...shell.matchAll(SQL_PIPE)].some(
      ({ index }) => !/\b(?:echo|printf)\b|<</.test(stepBefore(shell, index))
    )
  ) {
    return true
  }
  if (
    [...shell.matchAll(SQL_HIDDEN)].some(
      ({ 1: name, index }) =>
        !name ||
        ![...shell.matchAll(new RegExp(`\\b${name}(?:=(?!["']?\\$)| in )`, 'g'))].some((set) =>
          isWithin(keysOf(shell), index, set.index)
        )
    )
  ) {
    return true
  }
  return [...shell.matchAll(SQL_FILE), ...shell.matchAll(SQL_SOURCE)].some(([, file]) => {
    const name = file.split('/').at(-1) ?? file
    return (
      !/^(?:-|null)$/.test(name) &&
      !shell.split('\n').some((line) => line.includes('<<') && line.includes(name))
    )
  })
}

// Why a dot in the name: `@db:5432` is a container on this machine.
const REMOTE_DB =
  /\w:\/\/[^\s'"@/]*@(?!127\.)[\w-]+\.[\w.-]|host\s*=\s*\\?["']?(?!127\.|0\.0|host\.docker\.)[\w-]+\.[\w.-]|\.env\.prod/i

/** SQL that writes, unless a search in the same text only looks for it. */
function namesSqlWrite(shell: string): boolean {
  if (!writesSql(shell)) {
    return false
  }
  if (!SEARCHES.test(shell) || RUNS_SQL.test(shell)) {
    return true
  }
  const { own, heredocs } = textsApart(shell)
  return (
    !SEARCHES.test(own) &&
    [own, ...heredocs].some((text) => !SEARCHES.test(text) && writesSql(text))
  )
}

/** A server's database is written by any client: SQL, a migration, or a drop without SQL. */
export function writesServerDatabase(shell: string): boolean {
  return (
    (callsServer(shell) || REMOTE_DB.test(shell)) &&
    !isExplicitSqlRead(shell) &&
    (SCHEMA_MIGRATION.test(shell) ||
      namesSqlWrite(shell) ||
      DROPS_DATA.test(shell) ||
      (MONGO.test(shell) && MONGO_WRITE.test(shell)) ||
      runsUnseenSql(shell))
  )
}

// Why wider than a file write (review r2, 22.12): on a host off the list a checkout, an unpacked archive or a
// stopped service is a change too. What this misses still passes, as everything unknown does.
const CHANGES_MACHINE =
  /\bgit\s(?:[^\n;|&]*?\s)?(?:reset|clean|checkout|switch|restore|pull|merge|rebase|stash|apply)(?![\w-])|\b(?:docker|podman(?:-remote)?|nerdctl)\b[^\n;|&]*?\s(?:up|down|rm|rmi|stop|kill|build|load|prune|cp)\b|\b(?:systemctl|service|launchctl)\s(?![^\n;|&]*\b(?:status|is-\w+|show|cat|list[\w-]*)\b)|\btar\s+-?-?[a-z]*x|(?<![\w./-])(?:unzip|mkdir|chmod|chown|touch|user(?:add|del|mod)|passwd|reboot|shutdown|p?kill|killall|make)\s|\b(?:apt(?:-get)?|yum|dnf|apk|brew|pip3?|npm|pnpm|yarn|bun|snap)\s(?:[^\n;|&]*?\s)?(?:install|ci|add|remove|upgrade|run|purge|uninstall)\b/

// Why any pipe: what `… | ssh h` reads lands on that server.
const PIPED_TO_SERVER = /\|\s*(?:[^\s|]*\/)?ssh\s/

/**
 * Something is written, moved or deleted on a host off the owner's list, or sent to it.
 * Why no way out without a list (lead 22.12): autonomy.yaml that is missing or unreadable must not open the gate.
 */
export function changesForeignHost(shell: string): boolean {
  if (goesOnlyToOwnHosts(shell) || isExplicitSqlRead(shell)) {
    return false
  }
  const there = serverText(shell)
  return (
    sendsToServer(shell) ||
    PIPED_TO_SERVER.test(shell) ||
    writesFiles(there) ||
    CHANGES_MACHINE.test(there) ||
    REMOTE_DESTRUCTION.test(there)
  )
}

// Why (lead 22.12): a key or a cron line on a server is access to it, not its config.
const GRANTS_ACCESS =
  /(?:^|[\s;&|('"\x60])crontab\s+(?!(?:-u\s+\S+\s+)?-l\b)\S|(?:>|\b(?:tee|cp|mv|ln|install|scp|rsync)\s|\bsed\s[^\n;|&]*-i)[^\n;|&]*(?:authorized_keys|\/etc\/cron)/

export function grantsServerAccess(shell: string): boolean {
  return (
    /\bssh-copy-id\s/.test(shell) ||
    (GRANTS_ACCESS.test(shell) && (callsServer(shell) || sendsToServer(shell)))
  )
}
