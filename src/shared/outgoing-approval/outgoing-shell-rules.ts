// Custom build (outgoing-approval): which shell commands message people or delete something for good.
// Everything else an agent runs — pushes, merges, deploys, API writes — passes (owner's call, 02.10.2026);
// since 17.10 also /tmp cleanups over ssh, ssh control calls, loopback databases and lease pushes to a
// feature branch (gate-narrow).
import type { OutgoingAction } from './outgoing-action'
import { curlRewritesClickUpTaskText } from './outgoing-clickup-text-rules'
import { isOwnerTelegramPreview } from './outgoing-owner-telegram-rules'
import {
  holdsRemoteDestruction,
  holdsRemoteWrite,
  REMOTE_CALL,
  START
} from './outgoing-shell-remote'
import { isDestructiveGitPush } from './outgoing-git-push-rules'
import {
  CURL_SEND,
  DELETE_METHOD,
  GIT_PUSH,
  IRREVERSIBLE_RULES,
  RSYNC_DELETE,
  rsyncDeletesElsewhere,
  type ShellRule,
  UNREAD_SCRIPT_RULE
} from './outgoing-irreversible-rules'
import { uploadsEnvFile } from './outgoing-remote-upload'
import { APPROVALS_DB, writesApprovalsDb } from './outgoing-approvals-db'
import { reachesOutgoingGate } from './outgoing-gate-words'
import { envAccessRule } from './outgoing-remote-read'
import { editsAgentSettings, SETTINGS_FILE } from './outgoing-settings-edit'
import { withoutFileText, withoutMessageText } from './outgoing-file-text'
import { asDocker } from './outgoing-remote-scope'
import { withFedScripts } from './outgoing-fed-script'
import { withoutNoteHeredocs } from './outgoing-note-heredoc'
import { onlyEditsFiles } from './outgoing-inert-text'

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
// Why by address, whatever calls it (review r2, 22.12): curl, wget, httpie and a plain GET to Telegram all send.
const SEND_ADDRESS =
  /\bslack\.com\/api\/(?:chat\.(?:post|schedule|update|me)|files\.(?:upload|complete))|\bhooks\.slack\.com\/|\bapi\.telegram\.org\/bot[^\s'"]*\/(?:send|edit|forward|copy)/i
// Why by name: the address of a chat's webhook is a secret, so it comes from a variable.
const WEBHOOK = /(?:slack|discord|teams|telegram)\w{0,40}(?:hook|url)/i
// Why by name (review 22.12): a library sends without an address in the text.
const LIBRARY_SEND = /\bchat[._]?post\w+\s*\(|\bsend_?message\s*\(|\bsmtplib\b|\bsendmail\b/i

// Why inside a name too: an HTTP tool gateway spells it `/tools/refund_order`.
// Why no URL parsing (review r2, 22.12): the address starts with a variable as often as with `https://`.
const MONEY_PATH =
  /(?:https?:\/\/(?!localhost|127\.)|\$\w|\{\w)[^\s'"]*[/_-](?:refunds?|payouts?|transfers?|charges?|rebill|captures?|withdrawals?)(?![a-z])/i
const MONEY_LIBRARY = /\b(?:refunds?|payouts?|transfers?|charges?)\.create\s*\(/i
// Why anywhere in the command (review 22.12): a script or a variable keeps the address off the call.
const sendsMoney = (_segment: string, command: string): boolean => MONEY_PATH.test(command)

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
      sendsToPeople(command) && !isOwnerTelegramPreview(command, urlHosts(command), cwd)
  },
  {
    service: 'HTTP',
    operation: 'script message',
    hold: 'message',
    pattern: /^/,
    // Why: `grep "sendMessage("` and a commit message name the call and send nothing.
    holds: (_segment, command, cwd, _at, raw) => {
      const calls = withoutMessageText(command)
      return (
        (LIBRARY_SEND.test(calls) ||
          (SEND_ADDRESS.test(calls) && !isOwnerTelegramPreview(command, urlHosts(command), cwd))) &&
        !onlyEditsFiles(raw, cwd, (text) => LIBRARY_SEND.test(text) || SEND_ADDRESS.test(text))
      )
    }
  },
  { service: 'HTTP', operation: 'move money', hold: 'prod', pattern: MONEY_LIBRARY },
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
      sendsToPeople(command) && !isOwnerTelegramPreview(command, urlHosts(command), cwd)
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
    pattern: RSYNC_DELETE,
    holds: (segment, command, _cwd, at) => rsyncDeletesElsewhere(segment, command, at)
  },
  {
    // Lead 22.12: the owner's answers live there; a write could approve anything.
    service: 'Orca+',
    operation: 'write to the approvals database',
    hold: 'prod',
    pattern: APPROVALS_DB,
    holds: (_segment, command, cwd) => writesApprovalsDb(command, cwd)
  },
  {
    service: 'shell',
    operation: 'edit agent settings or hooks',
    hold: 'other',
    pattern: SETTINGS_FILE,
    holds: (_segment, command) => editsAgentSettings(command)
  },
  envAccessRule(REMOTE_CALL)
]

/** Why: a backslash-newline continues one command, so a flag on the next line still belongs to it. */
function joinShellContinuations(command: string): string {
  return command.replace(/\\\r?\n/g, ' ')
}

const ARGV_CALL =
  /(?:["']|\/)(?:ssh|scp|rsync|docker|podman|nerdctl|kubectl|git|psql|mysql|curl)["']\s*,/

/** Why: a script hands a call over as a list, `["ssh", "host-a", "rm -rf x"]`; joined, it reads as the shell's. */
function joinArgvLists(command: string): string {
  return ARGV_CALL.test(command)
    ? command
        .replace(/(["']ssh)["']\s*,\s*\[?\s*(?=[\w*])/g, '$1 $$')
        .replace(/["']\s*,\s*\[?\s*["']/g, ' ')
    : command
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
    body: command,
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
  const normalized = joinArgvLists(joinShellContinuations(judged))
  const shell = joinArgvLists(joinShellContinuations(withoutFileText(judged)))
  const fed = withFedScripts(shell, cwd)
  // Why both: podman may also be a folder or a host here, so the second reading only adds to the first.
  const readings = (text: string): string[] => [...new Set([text, asDocker(text)])]
  const unread = readings(shell).filter(
    (text) => (text === shell ? fed : withFedScripts(text, cwd)).unread
  )
  const held = [
    ...IRREVERSIBLE_RULES.filter((rule) =>
      readings(fed.text).some((text) => isHeld(rule, text, cwd, text))
    ),
    ...[UNREAD_SCRIPT_RULE].filter((rule) => unread.some((text) => isHeld(rule, text, cwd, text))),
    ...SHELL_RULES.filter((rule) =>
      readings(normalized).some((text) => isHeld(rule, text, cwd, judged))
    )
  ]
  // Why not for 'other': those only leave a line in the journal, and the hook never sent them all.
  const reaches = held.some(({ hold }) => hold !== 'other') && reachesOutgoingGate(command)
  return held
    .filter(({ hold }) => hold === 'other' || reaches)
    .map((rule) => actionFor(rule, command, normalized))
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

// Why only these: a ClickUp comment to nobody passes, by an MCP tool and by curl alike.
const COMMENT_TO_A_PERSON =
  /^(?=[\s\S]*api\.clickup\.com)(?=[\s\S]*\/(?:comment|reply)\b)[\s\S]*(?:notify_all\W{1,6}true|assignee\W{1,6}\d|\btag\b)/i

function sendsToPeople(command: string): boolean {
  return (
    WEBHOOK.test(command) || COMMENT_TO_A_PERSON.test(command) || urlsIn(command).some(isMessageUrl)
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
