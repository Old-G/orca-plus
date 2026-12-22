// Custom build (auto-approve): what a rule knows about the call it holds, carried on the action so the
// auto-approve switches never re-guess it from display text.
import type { PulseDraftKind } from '../pulse-types'
import type { OutgoingHoldClass } from './outgoing-action'

export type HoldSpec = OutgoingHoldClass | ((command: string) => OutgoingHoldClass)

/** A rule that names no class fails closed: people-facing kinds are messages, the rest prod. */
export function defaultHoldClass(draftKind: PulseDraftKind): OutgoingHoldClass {
  return draftKind === 'other' ? 'prod' : 'message'
}

export function worstHold(classes: OutgoingHoldClass[]): OutgoingHoldClass {
  return classes.includes('prod') ? 'prod' : classes.includes('message') ? 'message' : 'other'
}

/** A server write is prod when it runs SQL or a schema migration; a `.env`-only edit is agent work. */
// Owner 22.12: every write this rule holds — a migration, SQL, an edit of the server's .env — lands on a
// live server, so it keeps its card; reads no longer reach the rule.
export function remoteWriteHold(_command: string): OutgoingHoldClass {
  return 'prod'
}

const API_CALL = /\b(?:gh|glab)\s+api\b/
// Why anchored to the repo (Codex r3): `repos/releases/site` is a whole repo whose owner is named `releases`.
// A release, issue, label, hook or CI object inside a repo; the repo or an org itself has no tail.
// Why no refs, branches or tags (lead 21.12, Codex r5): an API path cannot tell a shared branch, so it keeps its card.
const API_SMALL_OBJECT =
  /^\/?(?:repos\/[^/\s]+\/[^/\s]+|projects\/[^/\s]+)\/(?:releases|issues|labels|comments|hooks|keys|variables|secrets|pipelines|merge_requests|actions\/(?:runs|caches|secrets|variables))\/[\w%.{}-]/
const API_PATH =
  /^\/?(?:repos|projects|orgs|users?|groups|enterprises|teams|gists|applications|installation)\//

/** Every path a `gh api` / `glab api` call names must be a small object inside a repo to count as agent work. */
export function apiDeleteHold(command: string): OutgoingHoldClass {
  const calls = command.split(/[\n;|&]+/).filter((call) => API_CALL.test(call))
  const small = (call: string): boolean => {
    const paths = call
      .split(/\s+/)
      .map((word) => word.replace(/^['"]+|['"]+$/g, ''))
      .filter((word) => API_PATH.test(word))
    return (
      paths.length > 0 && paths.every((path) => API_SMALL_OBJECT.test(path)) && !call.includes('..')
    )
  }
  return calls.every(small) ? 'other' : 'prod'
}

// Why global options (Codex r3): `docker --context prod compose down -v` loses the same volumes.
// Why every alias (Codex pre-ship 22.12): `container remove --volumes`, `compose rm -v`, `rm -fv` drop
// anonymous volumes as surely as `compose down -v`.
// Why fail closed (Codex r3-r9 on #313): every quote, option or line parser missed some form (`-f "R & D/x"`,
// `ssh host 'docker compose down' --volumes`, a `Don't` comment, a multi-line `$(…)`), so the whole command
// is read raw; only a bare `docker exec|run` that starts a command passes. Case-insensitive for `Docker.exe`.
const DOCKER = /\bdocker(?:-compose)?(?:\.exe)?(?![\w.-])/gi
const PAYLOAD =
  /^docker(?:\.exe)?\s+(?:(?:compose|container)\s+)?(?:exec|run)\s|^docker-compose(?:\.exe)?\s+(?:exec|run)\s/i
// Why a backslash too (Codex r9): `ssh host "docker compose down \"--volumes\""` hands on a plain flag.
const WORD = String.raw`\s[\\"']*`
const REMOVE = new RegExp(String.raw`${WORD}(?:rm|remove|down|prune)\b`, 'i')
const VOLUME_FLAG = new RegExp(String.raw`${WORD}(?:-[a-z]*v[a-z]*|--volumes)\b`, 'i')
const VOLUME_DROP = new RegExp(String.raw`${WORD}volume[\\"']*\s+[\\"']*(?:rm|remove|prune)\b`, 'i')
const SYSTEM_PRUNE = new RegExp(String.raw`${WORD}system[\\"']*\s+[\\"']*prune\b`, 'i')
// After a separator, a quote (`sh -c "…"`), `sudo`, `ssh host` or `VAR=x` (Codex r10).
const COMMAND_START =
  /(?:^|[;&|(\n`'"]|\bsudo|\bssh\s+(?:-\S+\s+)*[^\s-]\S*|\b[A-Z_][A-Z0-9_]*=\S*)\s*$/

/** Text from one Docker call up to the next `exec`/`run` payload; earliest positions settle it in one pass. */
function runLosesVolumes(run: string): boolean {
  const remove = run.search(REMOVE)
  const prune = run.search(SYSTEM_PRUNE)
  return (
    (remove >= 0 && VOLUME_FLAG.test(run.slice(remove + 1))) ||
    VOLUME_DROP.test(run) ||
    (prune >= 0 && /--volumes\b/.test(run.slice(prune)))
  )
}

/** Unescaped quotes of each kind: an odd count so far means the next `docker` sits inside an argument. */
function countQuotes(text: string, counts: { double: number; single: number }): void {
  for (const quote of text.replace(/\\./g, '').replace(/[^"']/g, '')) {
    counts[quote === '"' ? 'double' : 'single']++
  }
}

let lastCheck = { command: '', loses: false }

/** Any Docker call that drops volumes, run here or in a script it hands on (`ssh host '…'`). */
export function losesDockerVolumes(command: string): boolean {
  if (command === lastCheck.command) {
    return lastCheck.loses
  }
  const starts = [...command.matchAll(DOCKER)].map((match) => match.index)
  let run = ''
  // Why (Codex r9-r10): in `-f "/srv/Docker Run/x.yml" down -v` the open quote shows a path, not a call.
  const quotes = { double: 0, single: 0 }
  let loses = false
  for (const [i, start] of starts.entries()) {
    const chunk = command.slice(start, starts[i + 1] ?? command.length)
    const payload =
      PAYLOAD.test(chunk) &&
      quotes.double % 2 === 0 &&
      quotes.single % 2 === 0 &&
      COMMAND_START.test(command.slice(Math.max(0, start - 120), start))
    if (!payload) {
      run += chunk
      countQuotes(chunk, quotes)
    } else if (runLosesVolumes(run)) {
      loses = true
      break
    } else {
      run = ''
      quotes.double = quotes.single = 0
    }
  }
  lastCheck = { command, loses: loses || runLosesVolumes(run) }
  return lastCheck.loses
}

// Why: deleting a list, a folder or a database takes its contents along; one comment or event does not.
const SINGLE_OBJECT = new Set([
  'comment',
  'message',
  'task',
  'event',
  'reminder',
  'label',
  'tag',
  'note',
  'draft',
  'attachment',
  'issue',
  'ticket',
  'reply',
  'card'
])
const PROD_WORD = new Set([
  'bulk',
  'many',
  'all',
  'batch',
  'list',
  'folder',
  'space',
  'doc',
  'page',
  'workspace',
  'channel',
  'database',
  'table',
  'project',
  'repo',
  'repository',
  'volume',
  'bucket',
  'cluster',
  'server'
])

/** A delete tool is agent work when it names one small object and no container; anything else is prod. */
export function deleteHold(verbs: string[]): OutgoingHoldClass {
  return !verbs.some((token) => PROD_WORD.has(token)) &&
    verbs.some((token) => SINGLE_OBJECT.has(token))
    ? 'other'
    : 'prod'
}
