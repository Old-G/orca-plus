// Custom build (outgoing-approval): which shell commands message people or delete something for good.
// Everything else an agent runs — pushes, merges, deploys, API writes — passes (owner's call, 02.10.2026);
// since 17.10 also /tmp cleanups over ssh, ssh control calls, loopback databases and lease pushes to a
// feature branch (gate-narrow).
import { MAX_OUTGOING_BODY_LENGTH, type OutgoingAction } from './outgoing-action'
import { curlRewritesClickUpTaskText } from './outgoing-clickup-text-rules'
import { isOwnerTelegramPreview } from './outgoing-owner-telegram-rules'
import {
  holdsRemoteDestruction,
  holdsRemoteWrite,
  REMOTE_CALL,
  runsUnseenSql,
  START
} from './outgoing-shell-remote'
import { isDestructiveGitPush } from './outgoing-git-push-rules'
import {
  CURL_SEND,
  DELETE_METHOD,
  GIT_PUSH,
  IRREVERSIBLE_RULES,
  RSYNC_DELETE,
  type ShellRule
} from './outgoing-irreversible-rules'
import { uploadsEnvFile } from './outgoing-remote-upload'
import { writesSql } from './outgoing-remote-write'
import { envAccessRule } from './outgoing-remote-read'
import { withoutFileText } from './outgoing-file-text'
import { withoutNoteHeredocs } from './outgoing-note-heredoc'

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
// Why by name (review 22.12): a library sends without an address in the text.
const LIBRARY_SEND = /\bchat[._]?post\w+\s*\(|\bsend_?message\s*\(|\bsmtplib\b|\bsendmail\b/i

const MONEY_PATH = /\/(?:refunds?|payouts?|transfers?|charges?|captures?|withdrawals?)(?:\/|$)/i
// Why anywhere in the command (review 22.12): a script or a variable keeps the address off the call.
const sendsMoney = (_segment: string, command: string): boolean =>
  urlsIn(command).some((url) => MONEY_PATH.test(url.pathname) && !LOCAL_HOST.test(url.hostname))

const APPROVALS_DB = /orca-plus-pulse\.db/
const OPENS_DATABASE = /\bsqlite3[ \t][^\n;|&]*|\bconnect\([^\n]*/g
const READ_ONLY = /mode=ro\b|immutable=1|-readonly\b/
const REPLACES_APPROVALS_DB =
  /(?:\b(?:cp|mv|ln|rm|dd|rsync|truncate)\s|>)[^\n;|&]*orca-plus-pulse\.db['"]?\s*(?:$|[\n;|&)])/

/** Why each call (review 22.12): one read-only label excused the next call, which wrote. */
function onlyReadsDatabases(command: string): boolean {
  const calls = command.match(OPENS_DATABASE) ?? []
  return calls.length > 0 && calls.every((call) => READ_ONLY.test(call))
}

// Lead 22.12: agent settings, hooks and HQ autonomy.yaml — journaled until the owner decides on a card.
const SETTINGS = String.raw`(?:\.claude/|claude-profiles/[^\s'"]*/)(?:settings(?:\.local)?\.json|hooks/)|\bautonomy\.yaml`
const EDITS_SETTINGS = new RegExp(
  String.raw`(?:>>?\s*|\btee\s+(?:-a\s+)?|\bsed\s[^\n;|&]*-i[^\n;|&]*|\b(?:cp|mv|rm|ln)\s[^\n;|&]*)['"]?[^\s'";|&]*(?:${SETTINGS})|\.write_text\(|\bopen\([^)\n]*,\s*['"][wa]|json\.dump\(|writeFileSync\(`
)

// Owner 22.12: what passes here is journaled; IRREVERSIBLE_RULES keep the cards. Held here are only messages
// and calls judged with the script that makes them: money, a delete by API, the approvals' own database.
const SHELL_RULES: ShellRule[] = [
  {
    service: 'git',
    operation: 'force or delete push',
    hold: 'other',
    pattern: GIT_PUSH,
    holds: isDestructiveGitPush
  },
  {
    service: 'git',
    operation: 'send email',
    hold: 'message',
    pattern: new RegExp(String.raw`${START}git\s+(?:-\S+\s+)*send-email\b`)
  },
  {
    service: 'GitHub',
    operation: 'gh delete',
    hold: 'other',
    pattern: new RegExp(
      String.raw`${START}gh\s+(?:release|issue|run|secret|variable|label|cache|gist|ssh-key|gpg-key|codespace)\s+delete\b`
    )
  },
  {
    service: 'GitLab',
    operation: 'glab delete',
    hold: 'other',
    pattern: new RegExp(
      String.raw`${START}glab\s+(?:release|issue|mr|variable|label|ci|snippet)\s+delete\b`
    )
  },
  {
    service: 'GitHub/GitLab',
    operation: 'api delete',
    hold: 'other',
    pattern: new RegExp(
      String.raw`${START}(?:gh|glab)\s+api\b[^\n;|]*\s(?:-X\s*${DELETE_METHOD}|--method[=\s]+${DELETE_METHOD})`
    )
  },
  {
    service: 'HTTP',
    operation: 'message',
    hold: 'message',
    pattern: CURL_SEND,
    // Why the whole command (review 22.12): the address may be kept in a variable.
    holds: (_segment, command, cwd) =>
      urlsIn(command).some(isMessageUrl) && !isOwnerTelegramPreview(command, urlHosts(command), cwd)
  },
  { service: 'HTTP', operation: 'script message', hold: 'message', pattern: LIBRARY_SEND },
  {
    service: 'HTTP',
    operation: 'move money',
    hold: 'prod',
    pattern: CURL_SEND,
    holds: sendsMoney
  },
  {
    service: 'HTTP',
    operation: 'move money',
    hold: 'prod',
    pattern: SCRIPT_SEND,
    holds: sendsMoney
  },
  {
    service: 'ClickUp',
    operation: 'rewrite task name or description',
    hold: 'message',
    pattern: CURL_SEND,
    holds: curlRewritesClickUpTaskText
  },
  {
    service: 'HTTP',
    operation: 'script delete',
    hold: 'prod',
    pattern:
      /\b(?:requests|httpx|session|client|axios)\.delete\s*\(|\bmethod\s*[=:]\s*['"]DELETE['"]/i,
    hostScope: 'command'
  },
  {
    service: 'HTTP',
    operation: 'script message',
    hold: 'message',
    pattern: SCRIPT_SEND,
    holds: (_segment, command, cwd) =>
      urlsIn(command).some(isMessageUrl) && !isOwnerTelegramPreview(command, urlHosts(command), cwd)
  },
  {
    service: 'remote',
    operation: 'delete on a server or database',
    hold: 'other',
    pattern: REMOTE_CALL,
    holds: holdsRemoteDestruction
  },
  {
    service: 'remote',
    operation: 'write to a server database or config',
    hold: 'other',
    pattern: REMOTE_CALL,
    holds: (segment, command, _cwd, _at, raw) => holdsRemoteWrite(segment, command, raw)
  },
  {
    service: 'remote',
    operation: 'upload a .env to a server',
    hold: 'other',
    pattern: new RegExp(String.raw`${START}(?:scp|rsync)\s`),
    holds: (_segment, command) => uploadsEnvFile(command)
  },
  {
    service: 'remote',
    operation: 'delete on a server or database',
    hold: 'other',
    pattern: RSYNC_DELETE
  },
  {
    // Lead 22.12: the owner's answers live there; a write could approve anything.
    service: 'Orca+',
    operation: 'write to the approvals database',
    hold: 'prod',
    pattern: APPROVALS_DB,
    holds: (_segment, command) =>
      REPLACES_APPROVALS_DB.test(command) ||
      ((writesSql(command) || runsUnseenSql(command)) && !onlyReadsDatabases(command))
  },
  {
    service: 'shell',
    operation: 'edit agent settings or hooks',
    hold: 'other',
    pattern: new RegExp(SETTINGS),
    holds: (_segment, command) => EDITS_SETTINGS.test(command)
  },
  envAccessRule(REMOTE_CALL)
]

/** Why: a backslash-newline continues one command, so a flag on the next line still belongs to it. */
function joinShellContinuations(command: string): string {
  return command.replace(/\\\r?\n/g, ' ')
}

function actionFor(rule: ShellRule, command: string, normalized: string): OutgoingAction {
  const draftKind =
    rule.operation.includes('message') || rule.operation.includes('email') ? 'message' : 'other'
  return {
    service: rule.service,
    operation: rule.operation,
    draftKind,
    hold: rule.hold,
    target: firstRemoteHost(normalized),
    body: command.slice(0, MAX_OUTGOING_BODY_LENGTH),
    editField: 'command'
  }
}

/** Every rule that holds the command, the irreversible ones first; `cwd` is where the agent runs. */
export function classifyShellCommandAll(
  command: string | null,
  cwd: string | null = null
): OutgoingAction[] {
  if (!command?.trim()) {
    return []
  }
  // Owner 22.12: a note's text is judged as data, never as commands; the card still shows the whole call.
  const judged = withoutNoteHeredocs(command)
  const normalized = joinShellContinuations(judged)
  const shell = joinShellContinuations(withoutFileText(judged))
  return [
    ...IRREVERSIBLE_RULES.filter((rule) => isHeld(rule, shell, cwd, shell)),
    ...SHELL_RULES.filter((rule) => isHeld(rule, normalized, cwd, judged))
  ].map((rule) => actionFor(rule, command, normalized))
}

/** The rule that names the card: a message first, then what cannot be taken back. */
export function classifyShellCommand(
  command: string | null,
  cwd: string | null = null
): OutgoingAction | null {
  const all = classifyShellCommandAll(command, cwd)
  return (
    all.find((action) => action.hold === 'message') ??
    all.find((action) => action.hold === 'prod') ??
    all[0] ??
    null
  )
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

function isHeld(rule: ShellRule, command: string, cwd: string | null, raw: string): boolean {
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
      (rule.holds?.(segment, command, cwd, match.index, raw) ?? true)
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
