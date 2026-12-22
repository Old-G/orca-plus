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
// Why fail closed (Codex r3 on #313): parsing every option form misses some; only a plainly parsed
// `exec`/`run` payload (`docker exec c rm -v f`) passes, anything unclear keeps its card.
// One parse per option (Codex r4-r5): a value option (`-p exec`, `-Dc prod`) takes the next word, `-papp` none.
const VALUE_OPT = String.raw`(?:-[Dvh]*[cHlfp]|--(?:config|context|host|log-level|tlscacert|tlscert|tlskey|file|project-name|project-directory|workdir|env-file|profile|ansi|parallel|progress))`
const PLAIN_OPTS = String.raw`(?:\s+(?:${VALUE_OPT}\s+[^\s-]\S*|(?!${VALUE_OPT}(?:\s|$))-\S+))*`
const PAYLOAD = String.raw`(?!(?:${PLAIN_OPTS}\s+(?:compose${PLAIN_OPTS}\s+)?|-compose${PLAIN_OPTS}\s+)(?:exec|run)\s)`
const DOCKER_REMOVE = String.raw`\bdocker(?:\b|-compose\b)${PAYLOAD}[^\n;|&]*?\s(?:rm|remove|down|prune)\b[^\n;|&]*\s(?:-[a-zA-Z]*v[a-zA-Z]*|--volumes)\b`
const DOCKER_VOLUME_DROP = String.raw`\bdocker\b${PAYLOAD}[^\n;|&]*?\s(?:volume\s+(?:rm|remove|prune)\b|system\s+prune\b[^\n;|&]*\s--volumes\b)`
const DOCKER_VOLUME_LOSS = new RegExp(`${DOCKER_REMOVE}|${DOCKER_VOLUME_DROP}`)
const WORD_CHAR = /[\w./:=@+-]/

/**
 * Two views of a shell command: quotes dropped, so an ssh payload reads as commands; and each quoted or
 * escaped run kept as one word, so `-f "R & D/compose.yml"` stays one argument (Codex r4-r5).
 */
function shellViews(command: string): [string, string] {
  let bare = ''
  let words = ''
  let quote = ''
  for (let i = 0; i < command.length; i++) {
    let char = command[i]
    const escaped = char === '\\' && quote !== "'" && i + 1 < command.length
    if (escaped) {
      char = command[++i]
    } else if (quote ? char === quote : char === '"' || char === "'") {
      quote = quote ? '' : char
      continue
    }
    bare += char
    words += (quote || escaped) && !WORD_CHAR.test(char) ? '_' : char
  }
  return [bare, words]
}

/** Any Docker call that drops volumes, read both with and without its quotes; either reading holds. */
export function losesDockerVolumes(command: string): boolean {
  return (
    /\bdocker/.test(command) && shellViews(command).some((view) => DOCKER_VOLUME_LOSS.test(view))
  )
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
