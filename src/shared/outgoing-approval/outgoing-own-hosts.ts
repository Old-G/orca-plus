// Custom build (own-hosts, owner 22.12 «давай А»): a server write or a .env edit over ssh to the owner's
// own hosts passes without a card. A delete, any host off the list or anything unsure keeps the card.
// Judged on the classifier's own titles plus the ssh host; no new reading of what runs on the server.
import type { OutgoingAction } from './outgoing-action'
import { DOCKER_VOLUME_LOSS } from './outgoing-hold-class'
import { REMOTE_DESTRUCTION } from './outgoing-remote-own-rules'
import { hasPipeIntoScript, remoteSpans, SSH_CALL, sshHost } from './outgoing-remote-scope'
import { ENV_FILE } from './outgoing-remote-upload'
import { contextKeys } from './outgoing-shell-words'

export const OWN_HOSTS_MAX_COUNT = 50
const HOST_NAME = /^[a-z0-9][a-z0-9.-]{0,252}$/

/** Plain host names or ssh aliases as typed after `ssh`, lowercased; a pattern or user@ is dropped. */
export function normalizeOwnHosts(hosts: unknown): string[] {
  if (!Array.isArray(hosts)) {
    return []
  }
  const result: string[] = []
  for (const raw of hosts) {
    const host = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
    if (HOST_NAME.test(host) && !result.includes(host) && result.length < OWN_HOSTS_MAX_COUNT) {
      result.push(host)
    }
  }
  return result
}

const OWN_HOST_CLASSES = [
  { service: 'remote', operation: 'write to a server database or config' },
  { service: 'shell', operation: 'access a .env file' }
]

function isOwnHostClass(action: OutgoingAction): boolean {
  return OWN_HOST_CLASSES.some(
    (known) => known.service === action.service && known.operation === action.operation
  )
}

// Why: a word that deletes, drops or empties something, in any tool or language — rm, rmdir, unlink,
// DROP, DELETE FROM, deleteMany, prune, volume rm, FLUSHALL, git clean/reset, a migration rollback.
const DELETION_WORD =
  /(?<![A-Za-z])(?:rm\w*|unlink\w*|truncate\w*|shred|drop\w*|delete\w*|del|prune\w*|purge\w*|wipe\w*|flush\w*|destroy\w*|remove\w*|erase\w*|clean\w*|reset\w*|restore|discard\w*|uninstall\w*|rollback\w*|downgrade|undo\w*|stash|mkfs\w*|wipefs|fdisk|parted|shutdown|reboot|halt|poweroff|renew-anon-volumes)(?![A-Za-z])/i
// Why: these move, link or copy over a file, or run code whose writes the text does not show.
const OVERWRITE_TOOL =
  /(?<![\w.-])(?:mv|ln|dd|eval|xargs|parallel|crontab|alias|function)(?![\w.-])|-exec(?:dir)?\b|\bgit\s+checkout\s+(?:\S+\s+)*--(?:\s|$)|\bdocker\s+compose\b[^\n;&|]*\sup\b[^\n;&|]*\s-[a-zA-Z]*V\b/
// Why: inline code in another language can open a file for writing or delete it in words not listed.
const INLINE_SCRIPT =
  /(?<![\w.-])(?:python[\d.]*|perl|ruby|node|php|deno|bun|lua|awk|gawk)\s+(?:-\S+\s+)*-[a-zA-Z]*[cer]\b|(?<![\w.-])(?:python[\d.]*|perl|ruby|node|php)\s+-(?:\s|$)/
// Why: sed's `w` writes a whole file and `e` runs a command.
const SED_WRITE = /\bsed\b[^\n;&|]*(?:\/[gIiMmp\d]*[we]|[;{]\s*[we])(?=[\s'"}]|$)/
// Why `>` and `>|` (not `>>`, `>&2` or `->`/`=>`): it empties the file first.
const REDIRECT_OVER = /(?<![<>=-])(?:&|\d*)>\|?(?![>&])\s*("[^"]*"|'[^']*'|[^\s;&|<>()]+)?/g
const QUIET_TARGET = /^\/dev\/(?:null|stdout|stderr)$/
// Why: tee without -a and cp/install empty their destination first, like `>`.
const COPY_OVER = /(?<![\w.-])(tee|cp|install)\s+([^\n;&|)]*)/g

function isEnvPath(word: string): boolean {
  return !/[$`*?]/.test(word) && ENV_FILE.test(` ${word}`)
}

const unquote = (word: string): string => word.replace(/^['"]|['"]$/g, '')

function overwritesNonEnvFile(text: string): boolean {
  for (const match of text.matchAll(REDIRECT_OVER)) {
    const target = unquote(match[1] ?? '')
    if (!target || !(QUIET_TARGET.test(target) || isEnvPath(target))) {
      return true
    }
  }
  for (const match of text.matchAll(COPY_OVER)) {
    const words = match[2].trim().split(/\s+/).filter(Boolean).map(unquote)
    const files = words.filter((word) => !word.startsWith('-'))
    if (match[1] === 'tee') {
      const append = words.some((word) => /^(?:-[a-zA-Z]*a[a-zA-Z]*|--append)$/.test(word))
      if (!append && !files.every((file) => QUIET_TARGET.test(file) || isEnvPath(file))) {
        return true
      }
    } else if (words.some((word) => /^-[a-zA-Z]*t$|^--target-directory/.test(word))) {
      return true
    } else if (!isEnvPath(files.at(-1) ?? '')) {
      return true
    }
  }
  return false
}

/** Any sign that the command may delete, empty or overwrite something; extra cards are fine, a miss is not. */
export function mayDeleteSomething(command: string): boolean {
  // Why both: `'r'm` and `r\m` are `rm` to the shell.
  return [command, command.replace(/['"\\]/g, '')].some(
    (text) =>
      DELETION_WORD.test(text) ||
      OVERWRITE_TOOL.test(text) ||
      INLINE_SCRIPT.test(text) ||
      SED_WRITE.test(text) ||
      REMOTE_DESTRUCTION.test(text) ||
      DOCKER_VOLUME_LOSS.test(text) ||
      overwritesNonEnvFile(text)
  )
}

// Why: from inside the server these reach yet another machine, container engine or database.
const HOP_TOOL =
  /(?<![\w.-])(?:scp|rsync|sftp|kubectl|helm|nc|ncat|socat|telnet|ftp|curl|wget)(?![\w-])|DOCKER_HOST|--context\b|\s-H\s/
const DB_CLIENT =
  /(?<![\w.-])(?:psql|pg_\w+|mysql\w*|mariadb\w*|mongo\w*|redis-cli|sqlcmd)(?![\w-])/g
const DB_ELSEWHERE = /\s-h\s*\S|--host\b|:\/\/|(?<![-\w])(?:host|hostaddr|service)\s*=|[$`]/i

// Why: outside the ssh calls these reach a container engine or a database this text does not name.
const LOCAL_SERVER_TOOL =
  /(?<![\w.-])(?:ssh|docker(?:-compose)?|podman|psql|mysql\w*|mariadb\w*|mongo\w*|redis-cli|sqlite3)(?![\w-])/
// Why: what runs comes from a file, a pipe or a substitution the text does not show.
const HIDDEN_CODE = /\$\(|`|[<>]\(|(?<!<)<(?![<&])|\|[^;&\n]*(?<![\w.-])ssh(?![\w-])/

function dbReachesElsewhere(text: string): boolean {
  return [...text.matchAll(DB_CLIENT)].some((match) => {
    const rest = text.slice(match.index)
    const end = rest.search(/[\n;|&]/)
    return DB_ELSEWHERE.test(end === -1 ? rest : rest.slice(0, end))
  })
}

/**
 * The command's server part: each top-level ssh call names a listed host, nothing in the command hops on
 * or hides what runs, and what is left once those calls are blanked out (`local`) runs on this machine.
 */
export function ownHostScope(
  command: string,
  ownHosts: readonly string[]
): { local: string } | null {
  if (ownHosts.length === 0) {
    return null
  }
  const keys = contextKeys(command)
  const spans = remoteSpans(command, keys)
  const calls = [...command.matchAll(SSH_CALL)]
  // Why: an ssh in a quote, subshell or substitution has no remote command the text shows.
  if (calls.length === 0 || spans.length !== calls.length) {
    return null
  }
  for (const call of calls) {
    const host = sshHost(command, (call.index ?? 0) + call[0].length)
    if (!host || !ownHosts.includes(host.toLowerCase())) {
      return null
    }
  }
  // Why the whole text: a heredoc body runs on the server but sits outside the ssh call's span.
  if (HOP_TOOL.test(command) || dbReachesElsewhere(command) || HIDDEN_CODE.test(command)) {
    return null
  }
  let local = command
  for (const [start, end] of spans) {
    local = local.slice(0, start) + ' '.repeat(end - start) + local.slice(end)
  }
  return LOCAL_SERVER_TOOL.test(local) ? null : { local }
}

/**
 * A held Bash call passes when the classifier held it only as a server write or a .env access (or for
 * what passes on its own), every ssh host is listed, nothing else in it reaches a server and nothing in
 * it may delete. `localHolds`: the classifier and server-tool check run on the local part alone.
 */
export function approvesOnOwnHosts(
  command: string,
  held: readonly OutgoingAction[],
  ownHosts: readonly string[],
  passesAlone: (action: OutgoingAction) => boolean,
  localHolds: (local: string) => boolean
): boolean {
  if (!held.some(isOwnHostClass) || !held.every((a) => isOwnHostClass(a) || passesAlone(a))) {
    return false
  }
  const scope = ownHostScope(command, ownHosts)
  return (
    scope !== null &&
    !localHolds(scope.local) &&
    !mayDeleteSomething(command) &&
    !hasPipeIntoScript(command)
  )
}
