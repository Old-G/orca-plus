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
  START
} from './outgoing-shell-remote'
import { gitPushHold, isDestructiveGitPush } from './outgoing-git-push-rules'
import {
  apiDeleteHold,
  dropsDockerVolumes,
  remoteWriteHold,
  type HoldSpec
} from './outgoing-hold-class'
import { uploadsEnvFile } from './outgoing-remote-upload'
import { envAccessRule } from './outgoing-remote-read'
import { REMOTE_DB_URL_RULE } from './outgoing-remote-write'
import { withoutNoteHeredocs } from './outgoing-note-heredoc'

type ShellRule = {
  service: string
  operation: string
  pattern: RegExp
  /** What the call is for auto-approve; unnamed fails closed. */
  hold: HoldSpec
  /** Loopback-only calls are exempt: `segment` checks each matched command, `command` the whole text. */
  hostScope?: 'segment' | 'command'
  /** Narrows a match: only matched commands this accepts are held. */
  holds?: (segment: string, command: string, cwd: string | null, at: number, raw: string) => boolean
}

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
    hold: gitPushHold,
    pattern: new RegExp(
      String.raw`${START}git\s+(?:(?:-C|-c|--git-dir|--work-tree)\s+\S+\s+|--?[\w-]+(?:=\S+)?\s+)*push\b`
    ),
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
    service: 'GitHub',
    operation: 'gh delete',
    hold: 'prod',
    pattern: new RegExp(String.raw`${START}gh\s+repo\s+delete\b`)
  },
  {
    service: 'GitHub',
    operation: 'gh api delete',
    hold: apiDeleteHold,
    pattern: new RegExp(
      String.raw`${START}gh\s+api\b[^\n;|]*\s(?:-X\s*${DELETE_METHOD}|--method[=\s]+${DELETE_METHOD})`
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
    service: 'GitLab',
    operation: 'glab delete',
    hold: 'prod',
    pattern: new RegExp(String.raw`${START}glab\s+repo\s+delete\b`)
  },
  {
    service: 'GitLab',
    operation: 'glab api delete',
    hold: apiDeleteHold,
    pattern: new RegExp(
      String.raw`${START}glab\s+api\b[^\n;|]*\s(?:-X\s*${DELETE_METHOD}|--method[=\s]+${DELETE_METHOD})`
    )
  },
  {
    service: 'HTTP',
    operation: 'curl delete',
    hold: 'prod',
    pattern: new RegExp(
      String.raw`${START}curl\b[^\n;|]*?\s(?:-X\s*${DELETE_METHOD}|--request[=\s]+${DELETE_METHOD})`
    ),
    hostScope: 'segment'
  },
  {
    service: 'HTTP',
    operation: 'message',
    hold: 'message',
    pattern: CURL_SEND,
    holds: (segment, command, cwd) =>
      urlsIn(segment).some(isMessageUrl) && !isOwnerTelegramPreview(command, urlHosts(command), cwd)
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
    operation: 'wget delete',
    hold: 'prod',
    pattern: new RegExp(String.raw`${START}wget\b[^\n;|]*--method[=\s]+${DELETE_METHOD}`),
    hostScope: 'segment'
  },
  {
    service: 'HTTP',
    operation: 'httpie delete',
    hold: 'prod',
    pattern: new RegExp(String.raw`${START}(?:https?|xh)\s+(?:-\S+\s+)*DELETE\s`),
    hostScope: 'segment'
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
    hold: 'prod',
    pattern: REMOTE_CALL,
    holds: holdsRemoteDestruction
  },
  {
    service: 'remote',
    operation: 'write to a server database or config',
    hold: remoteWriteHold,
    pattern: REMOTE_CALL,
    holds: (segment, command, _cwd, _at, raw) => holdsRemoteWrite(segment, command, raw)
  },
  REMOTE_DB_URL_RULE,
  {
    service: 'remote',
    operation: 'upload a .env to a server',
    // Owner 22.12: a server's config keeps its card now that a server name alone no longer holds.
    hold: 'prod',
    pattern: new RegExp(String.raw`${START}(?:scp|rsync)\s`),
    holds: (_segment, command) => uploadsEnvFile(command)
  },
  {
    // Codex 22.12: an rsync that deletes on a remote side drops server files; with the server-name
    // fallback gone it needs its own rule.
    service: 'remote',
    operation: 'delete on a server or database',
    hold: 'prod',
    pattern: new RegExp(String.raw`${START}rsync\s[^\n;|&]*--(?:delete|remove-source-files)`),
    // Why any colon (Codex r2): a quoted, bracketed or `-e` destination is remote too; any doubt holds.
    holds: (segment) => /:/.test(segment) || /\s-e\b/.test(segment)
  },
  {
    // Codex pre-ship 22.12: a remote Docker context (`docker --context prod compose down -v`) is no ssh
    // call; losing volumes is prod wherever they live.
    service: 'remote',
    operation: 'delete on a server or database',
    hold: 'prod',
    // Why anchored: one look at the whole command, however many times it names docker.
    pattern: /^[\s\S]*?\b(?:docker|podman|nerdctl)\b/i,
    holds: (_segment, command) => dropsDockerVolumes(command)
  },
  {
    service: 'deploy',
    operation: 'destroy',
    hold: 'prod',
    pattern: new RegExp(
      String.raw`${START}(?:kubectl\s+delete\b|terraform\s+destroy\b|fly\s+(?:apps\s+)?destroy\b|(?:npm|pnpm|yarn)\s+unpublish\b|aws\s+\S+\s+(?:rm|rb|delete-[\w-]+)\b)`
    )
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
  const hold = typeof rule.hold === 'function' ? rule.hold(normalized) : rule.hold
  return {
    service: rule.service,
    operation: rule.operation,
    draftKind,
    hold,
    target: firstRemoteHost(normalized),
    body: command.slice(0, MAX_OUTGOING_BODY_LENGTH),
    editField: 'command'
  }
}

/** Every rule that holds the command, not only the first; `cwd` is where the agent runs. */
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
  return SHELL_RULES.filter((rule) => isHeld(rule, normalized, cwd, judged)).map((rule) =>
    actionFor(rule, command, normalized)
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
  const judged = withoutNoteHeredocs(command)
  const normalized = joinShellContinuations(judged)
  const rule = SHELL_RULES.find((candidate) => isHeld(candidate, normalized, cwd, judged))
  return rule ? actionFor(rule, command, normalized) : null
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
