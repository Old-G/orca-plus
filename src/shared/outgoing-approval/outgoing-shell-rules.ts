// Custom build (outgoing-approval): which shell commands message people or delete something for good.
// Everything else an agent runs — pushes, merges, deploys, API writes — passes (owner's call, 02.10.2026);
// since 17.10 also /tmp cleanups over ssh, ssh control calls, loopback databases and lease pushes to a
// feature branch (gate-narrow).
import { MAX_OUTGOING_BODY_LENGTH, type OutgoingAction } from './outgoing-action'
import { curlRewritesClickUpTaskText } from './outgoing-clickup-text-rules'
import { isOwnerTelegramPreview } from './outgoing-owner-telegram-rules'
import { isOwnRemoteWork, REMOTE_DESTRUCTION } from './outgoing-remote-own-rules'
import { ENV_FILE, uploadsEnvFile } from './outgoing-remote-upload'

type ShellRule = {
  service: string
  operation: string
  pattern: RegExp
  /** Loopback-only calls are exempt: `segment` checks each matched command, `command` the whole text. */
  hostScope?: 'segment' | 'command'
  /** Narrows a match: only matched commands this accepts are held. */
  holds?: (segment: string, command: string, cwd: string | null) => boolean
}

// Why: a command word starts the text or follows a separator, a subshell, whitespace, a quote
// (`bash -c "git push"`) or a path (`/usr/bin/ssh`).
const START = String.raw`(?:^|[\s;&|(\x60{"'/]|\$\()`
// Why (Codex 14.12): global options, some with a value, can precede a subcommand —
// `flask --app app db upgrade`, `knex --knexfile k.js migrate:latest`, `kubectl -n prod exec`.
// One shell word: quoted, escaped and bare pieces glued together (`"$HOME"/.kube/config`,
// `Kube\ Config/prod.yaml`) — the shell passes them as one argument (Codex 14.12, round 5).
// Inside double quotes `\"` stays in the word (`--app=myapp:"create_app(\"prod\")"`); single quotes have no escapes.
const CLI_WORD_PIECE = String.raw`(?:"(?:[^"\\]|\\.)*"|'[^']*'|\\.|[^\s'"\\])`
const CLI_VALUE = String.raw`(?![-;&|])${CLI_WORD_PIECE}+`
// Why pieces never overlap (Codex 14.12): each starts with its own character (`"`, `'`, `\` or a bare
// one), so a word splits only one way; overlapping branches backtrack exponentially.
const CLI_OPTIONS = String.raw`(?:-[^\s=]+(?:=${CLI_WORD_PIECE}*|\s+${CLI_VALUE})?\s+)*`
// Why kubectl exec (Codex 14.12): a command run in a cluster pod runs on a server too.
const REMOTE_CALL = new RegExp(
  String.raw`${START}(?:ssh|psql|mysql|mongosh|kubectl\s+${CLI_OPTIONS}exec)\s`
)

const DELETE_METHOD = String.raw`['"]?DELETE\b`

const CURL_SEND = new RegExp(
  String.raw`${START}curl\b[^\n;|]*?\s(?:-[A-Za-z]*[dFT][A-Za-z]*(?=[\s'"@{=]|$)|--data[\w-]*|--form[\w-]*|--json|--upload-file|-X\s*['"]?(?:POST|PUT|PATCH)\b|--request[=\s]+['"]?(?:POST|PUT|PATCH)\b)`
)

const SCRIPT_SEND =
  /\b(?:requests|httpx|session|client|axios)\.(?:post|put|patch)\s*\(|\bmethod\s*[=:]\s*['"](?:POST|PUT|PATCH)['"]|\burlopen\s*\([^)]*\bdata\s*=/i

// Why: services whose only job is delivering a message to a person; a path pins the multi-purpose ones.
const MESSAGE_HOST =
  /^(?:[\w-]+\.)*(?:slack\.com|api\.telegram\.org|gmail\.googleapis\.com|api\.sendgrid\.com|api\.mailgun\.net|api\.postmarkapp\.com|api\.resend\.com|api\.twilio\.com|discord(?:app)?\.com)$/i

const MESSAGE_PATH = [
  { host: /^graph\.microsoft\.com$/i, path: /\/sendMail\b/i },
  { host: /^desk\.zoho\.[a-z.]+$/i, path: /\/sendReply\b/i },
  { host: /^api\.clickup\.com$/i, path: /\/chat\// }
]

const SHELL_RULES: ShellRule[] = [
  {
    service: 'git',
    operation: 'force or delete push',
    pattern: new RegExp(
      String.raw`${START}git\s+(?:(?:-C|-c|--git-dir|--work-tree)\s+\S+\s+|--?[\w-]+(?:=\S+)?\s+)*push\b`
    ),
    holds: isDestructiveGitPush
  },
  {
    service: 'git',
    operation: 'send email',
    pattern: new RegExp(String.raw`${START}git\s+(?:-\S+\s+)*send-email\b`)
  },
  {
    service: 'GitHub',
    operation: 'gh delete',
    pattern: new RegExp(
      String.raw`${START}gh\s+(?:repo|release|issue|run|secret|variable|label|cache|gist|ssh-key|gpg-key|codespace)\s+delete\b`
    )
  },
  {
    service: 'GitHub',
    operation: 'gh api delete',
    pattern: new RegExp(
      String.raw`${START}gh\s+api\b[^\n;|]*\s(?:-X\s*${DELETE_METHOD}|--method[=\s]+${DELETE_METHOD})`
    )
  },
  {
    service: 'GitLab',
    operation: 'glab delete',
    pattern: new RegExp(
      String.raw`${START}glab\s+(?:repo|release|issue|mr|variable|label|ci|snippet)\s+delete\b`
    )
  },
  {
    service: 'GitLab',
    operation: 'glab api delete',
    pattern: new RegExp(
      String.raw`${START}glab\s+api\b[^\n;|]*\s(?:-X\s*${DELETE_METHOD}|--method[=\s]+${DELETE_METHOD})`
    )
  },
  {
    service: 'HTTP',
    operation: 'curl delete',
    pattern: new RegExp(
      String.raw`${START}curl\b[^\n;|]*?\s(?:-X\s*${DELETE_METHOD}|--request[=\s]+${DELETE_METHOD})`
    ),
    hostScope: 'segment'
  },
  {
    service: 'HTTP',
    operation: 'message',
    pattern: CURL_SEND,
    holds: (segment, command, cwd) =>
      urlsIn(segment).some(isMessageUrl) && !isOwnerTelegramPreview(command, urlHosts(command), cwd)
  },
  {
    service: 'ClickUp',
    operation: 'rewrite task name or description',
    pattern: CURL_SEND,
    holds: curlRewritesClickUpTaskText
  },
  {
    service: 'HTTP',
    operation: 'wget delete',
    pattern: new RegExp(String.raw`${START}wget\b[^\n;|]*--method[=\s]+${DELETE_METHOD}`),
    hostScope: 'segment'
  },
  {
    service: 'HTTP',
    operation: 'httpie delete',
    pattern: new RegExp(String.raw`${START}(?:https?|xh)\s+(?:-\S+\s+)*DELETE\s`),
    hostScope: 'segment'
  },
  {
    service: 'HTTP',
    operation: 'script delete',
    pattern:
      /\b(?:requests|httpx|session|client|axios)\.delete\s*\(|\bmethod\s*[=:]\s*['"]DELETE['"]/i,
    hostScope: 'command'
  },
  {
    service: 'HTTP',
    operation: 'script message',
    pattern: SCRIPT_SEND,
    holds: (_segment, command, cwd) =>
      urlsIn(command).some(isMessageUrl) && !isOwnerTelegramPreview(command, urlHosts(command), cwd)
  },
  {
    service: 'remote',
    operation: 'delete on a server or database',
    pattern: REMOTE_CALL,
    holds: holdsRemoteDestruction
  },
  {
    service: 'remote',
    operation: 'write to a server database or config',
    pattern: REMOTE_CALL,
    holds: holdsRemoteWrite
  },
  {
    service: 'remote',
    operation: 'upload a .env to a server',
    pattern: new RegExp(String.raw`${START}(?:scp|rsync)\s`),
    holds: (_segment, command) => uploadsEnvFile(command)
  },
  {
    service: 'deploy',
    operation: 'destroy',
    pattern: new RegExp(
      String.raw`${START}(?:kubectl\s+delete\b|terraform\s+destroy\b|fly\s+(?:apps\s+)?destroy\b|(?:npm|pnpm|yarn)\s+unpublish\b|aws\s+\S+\s+(?:rm|rb|delete-[\w-]+)\b)`
    )
  }
]

// Custom build (gate-narrow, owner 17.10): an ssh control call runs nothing on the server.
// Why: only when nothing follows the host — `ssh -O check host <command>` must not pass a command.
const SSH_CONTROL =
  /^(?:\S*\/)?ssh\s+(?:(?:-[oFiSpl]\s+\S+|-\S+)\s+)*-O\s*(?:check|exit|stop|cancel)\s+[\w.@-]+$/
const DB_CLIENT = /^(?:\S*\/)?(?:psql|mysql|mongosh)\s/
const DB_HOST = /(?:\s-h\s*|--host[=\s]+)['"]?([^\s'"]+)/gi
// Why: a URI, a conninfo string or a variable can name another server that -h does not override.
const DB_OTHER_TARGET = /:\/\/|(?<![-\w])(?:host|hostaddr|service)\s*=|[$`]/i
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
// Why: a target the shell would expand or unquote cannot be judged from its text.
const SHELL_EXPANSION = /[$`\\'"{}~]/

/** The command names exactly one host, a loopback one, and nothing else that could pick a server. */
function onlyLoopbackDb(segment: string): boolean {
  const hosts = [...segment.matchAll(DB_HOST)].map((match) => match[1] ?? '')
  return (
    hosts.length === 1 && LOOPBACK.has(hosts[0].toLowerCase()) && !DB_OTHER_TARGET.test(segment)
  )
}

function holdsRemoteDestruction(segment: string, command: string): boolean {
  const call = segment.trim().replace(/^[\s;&|(\x60{"']+/, '')
  if (SSH_CONTROL.test(call)) {
    return false
  }
  // Why: a database on this machine (a test container on loopback) is not a server.
  if (DB_CLIENT.test(call) && onlyLoopbackDb(call) && !/(?:^|[\s/;&|("'])ssh\s/.test(command)) {
    return false
  }
  // Custom build (gate-narrow, remote-own-work): /tmp cleanups and the owner's listed deploys pass.
  return REMOTE_DESTRUCTION.test(command) && !isOwnRemoteWork(command)
}

// Custom build (prod-write, owner 13.12): a migration, a data or schema change, or an edit of the
// server's .env, run on a server — over ssh, in a container there, or by a client to a remote database.
// Reads (SELECT, logs, inspect, `alembic current`) stay free. The owner's remote_no_approve list covers
// cleanups only, so it does not excuse these.
const SCHEMA_MIGRATION = new RegExp(
  String.raw`\balembic\b[^\n;|&]*?\s(?:upgrade|downgrade|stamp)\b|\b(?:manage\.py|django-admin)\s+${CLI_OPTIONS}migrate\b|\bflask\s+${CLI_OPTIONS}db\s+(?:upgrade|downgrade|stamp)\b|\bprisma\s+${CLI_OPTIONS}(?:migrate\s+(?:deploy|reset|dev)|db\s+push)\b|\b(?:rake|rails)\s+${CLI_OPTIONS}db:(?:migrate|rollback|reset|drop|schema:load|seed)\b|\bknex\s+${CLI_OPTIONS}migrate:(?:latest|up|down|rollback)\b`,
  'i'
)
// Why MySQL modifiers (Codex 14.12): `INSERT IGNORE INTO`, `INSERT t PARTITION (p0) VALUES` and the
// multi-table `DELETE t1 FROM t1 JOIN t2` write as surely as the plain forms.
// Why `UPDATE <name> SET … =` and not a bare UPDATE: `apt update` and `SELECT … FOR UPDATE` are no
// writes. Line breaks inside the statement count as spaces (Codex 13.12); a shell `set -e` on a later
// line is no SET clause, and an assignment needs its `=`.
const SQL_WRITE =
  /\bUPDATE\s[^;&|]*?\bSET\b(?!\s*[-+][a-zA-Z])(?:--[^\n]*\n|[^;&|])*?=|\b(?:(?:INSERT|REPLACE)\s+(?:(?:LOW_PRIORITY|DELAYED|HIGH_PRIORITY|IGNORE)\s+)*(?:INTO\s+)?(?:`[^`]*`|[\w.])+(?:\s+PARTITION\s*\([^)]*\))?(?:\s*\(|\s+(?:VALUES?|SET|SELECT)\b)|INSERT\s+(?:(?:LOW_PRIORITY|DELAYED|HIGH_PRIORITY|IGNORE)\s+)*INTO|(?:REPLACE|UPSERT)\s+(?:(?:LOW_PRIORITY|DELAYED)\s+)*INTO|DELETE\s+(?:(?:LOW_PRIORITY|QUICK|IGNORE)\s+)*(?:(?:`[^`]*`|[\w.*])+(?:\s*,\s*(?:`[^`]*`|[\w.*])+)*\s+)?FROM|MERGE\s+INTO|TRUNCATE|ALTER\s+(?:TABLE|DATABASE|SCHEMA|ROLE|USER|SEQUENCE|INDEX|VIEW|MATERIALIZED|TYPE|FUNCTION|EXTENSION|SYSTEM)|DROP\s+(?:TABLE|DATABASE|SCHEMA|ROLE|USER|SEQUENCE|INDEX|VIEW|MATERIALIZED|TYPE|FUNCTION|TRIGGER|EXTENSION|COLUMN|CONSTRAINT|OWNED)|CREATE\s+(?:OR\s+REPLACE\s+)?(?:UNIQUE\s+)?(?:TABLE|DATABASE|SCHEMA|ROLE|USER|SEQUENCE|INDEX|VIEW|MATERIALIZED|TYPE|FUNCTION|TRIGGER|EXTENSION|POLICY)|GRANT\s|REVOKE\s|COPY\s+[\w."]+\s*(?:\([^)]*\)\s*)?FROM|REINDEX|VACUUM\s+FULL|CLUSTER\s)\b|\.(?:insert_?(?:one|many)|update_?(?:one|many)|replace_?one|delete_?(?:one|many)|bulk_?write)\s*\(/i
// Why broad (Codex round 2, owner rule «cut the surface»): a file named .env (or .env.<stage>) and any
// writing tool in the same server command go to a card — a `cp .env /tmp/bak` card is cheap, a missed
// edit is not. `cat .env`, `grep KEY .env` and `--env-file .env` alone stay free.
const WRITING_TOOL =
  /\bsed\s[^\n;|&]*-[a-zA-Z]*i\b|\b(?:tee|truncate|cp|mv|install|rsync|scp|dd|ln|rm)\s|>/
const ENV_FILE_WRITE = { test: (text: string) => ENV_FILE.test(text) && WRITING_TOOL.test(text) }
const SSH_ANYWHERE = /(?:^|[\s/;&|(\x60{"'])ssh\s/
/** A write lands on a server: an ssh call, or a database client that names a non-loopback host. */
function holdsRemoteWrite(segment: string, command: string): boolean {
  const call = segment.trim().replace(/^[\s;&|(\x60{"']+/, '')
  if (SSH_CONTROL.test(call)) {
    return false
  }
  if (DB_CLIENT.test(call) && !SSH_ANYWHERE.test(command)) {
    return !onlyLoopbackDb(call) && SQL_WRITE.test(command)
  }
  return (
    SCHEMA_MIGRATION.test(command) ||
    SQL_WRITE.test(command) ||
    // Why from the first server call on: a local `.env` read into a temp file before it is no server edit.
    ENV_FILE_WRITE.test(command.slice(Math.max(0, command.search(REMOTE_CALL))))
  )
}

const DESTRUCTIVE_PUSH_FLAG =
  /^(?:--force(?:-with-lease|-if-includes)?(?:=\S*)?|--delete|--mirror|--prune|-[a-zA-Z]*[fd][a-zA-Z]*)$/

function words(segment: string): string[] {
  return segment
    .split(/\s+/)
    .map((word) => word.replace(/^[("'`]+|[)"'`]+$/g, ''))
    .filter(Boolean)
}

const LEASE_FLAG = /^--force-(?:with-lease|if-includes)(?:=\S*)?$/
// Why: branches others build on; a lease does not make rewriting them safe.
const SHARED_BRANCH =
  /^(?:HEAD|main|master|develop|dev|production|prod|staging|release(?:[/-].*)?)$/

/** A push that rewrites or deletes remote history: force, delete, mirror, prune, `+ref` or `:ref`. */
export function isDestructiveGitPush(segment: string): boolean {
  const tokens = words(segment)
  const gitAt = tokens.findIndex((token) => /(?:^|\/)git$/.test(token))
  const pushAt = tokens.indexOf('push', gitAt + 1)
  if (gitAt === -1 || pushAt === -1) {
    return false
  }
  const args = tokens.slice(pushAt + 1)
  const destructive = args.filter(
    (token) => DESTRUCTIVE_PUSH_FLAG.test(token) || token.startsWith('+') || token.startsWith(':')
  )
  if (destructive.length === 0) {
    return false
  }
  // Custom build (gate-narrow, owner 17.10): a lease push to a named feature branch passes.
  const refs = args.filter((token) => !token.startsWith('-')).slice(1)
  return !(
    destructive.every((token) => LEASE_FLAG.test(token)) &&
    refs.length > 0 &&
    refs.every(
      (ref) =>
        !SHELL_EXPANSION.test(ref) &&
        !SHARED_BRANCH.test((ref.split(':').at(-1) ?? ref).replace(/^refs\/heads\//, ''))
    )
  )
}

/** `cwd` is where the agent runs; it scopes the project-only passes. */
export function classifyShellCommand(
  command: string | null,
  cwd: string | null = null
): OutgoingAction | null {
  if (!command?.trim()) {
    return null
  }
  // Why: a backslash-newline continues one command, so a flag on the next line still belongs to it.
  const normalized = command.replace(/\\\r?\n/g, ' ')
  const rule = SHELL_RULES.find((candidate) => isHeld(candidate, normalized, cwd))
  if (!rule) {
    return null
  }
  return {
    service: rule.service,
    operation: rule.operation,
    draftKind:
      rule.operation.includes('message') || rule.operation.includes('email') ? 'message' : 'other',
    target: firstRemoteHost(normalized),
    body: command.slice(0, MAX_OUTGOING_BODY_LENGTH),
    editField: 'command'
  }
}

const LOCAL_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?|[\w-]+\.localhost)$/i

function urlsIn(text: string): URL[] {
  return [...text.matchAll(/\bhttps?:\/\/[^\s'"]+/gi)].flatMap((match) => {
    try {
      return [new URL(match[0])]
    } catch {
      return []
    }
  })
}

function urlHosts(text: string): string[] {
  return [...text.matchAll(/\bhttps?:\/\/(\[[^\]]+\]|[^/\s'"?:#]+)/gi)].map((match) => match[1])
}

function isMessageUrl(url: URL): boolean {
  return (
    MESSAGE_HOST.test(url.hostname) ||
    MESSAGE_PATH.some((entry) => entry.host.test(url.hostname) && entry.path.test(url.pathname))
  )
}

function isHeld(rule: ShellRule, command: string, cwd: string | null): boolean {
  if (rule.hostScope === 'command') {
    return rule.pattern.test(command) && !onlyLocalHosts(command)
  }
  if (!rule.hostScope && !rule.holds) {
    return rule.pattern.test(command)
  }
  // Why: one local or harmless call must not excuse a second one in the same command.
  const global = new RegExp(rule.pattern.source, `${rule.pattern.flags.replace('g', '')}g`)
  return [...command.matchAll(global)].some((match) => {
    const segment = segmentAt(command, match.index)
    return (
      !(rule.hostScope === 'segment' && onlyLocalHosts(segment)) &&
      (rule.holds?.(segment, command, cwd) ?? true)
    )
  })
}

/** No URL at all counts as remote: the target may hide in a variable. */
function onlyLocalHosts(text: string): boolean {
  const hosts = urlHosts(text)
  return hosts.length > 0 && hosts.every((host) => LOCAL_HOST.test(host))
}

function segmentAt(command: string, index: number): string {
  const rest = command.slice(index)
  const end = rest.slice(1).search(/[\n;|]|&&/)
  return end === -1 ? rest : rest.slice(0, end + 1)
}

function firstRemoteHost(command: string): string | null {
  return urlHosts(command).find((host) => !LOCAL_HOST.test(host)) ?? null
}
