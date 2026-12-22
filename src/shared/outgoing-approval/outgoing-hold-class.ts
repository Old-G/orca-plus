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
// Why fail closed (Codex r3-r11 on #313): every quote, option, line or command-start parser missed some form
// (`-f "R & D/x"`, `ssh host 'docker compose down' --volumes`, a `Don't` comment, `"$(realpath "Docker Run/x")"`),
// so the command is read raw from its first `docker`; `docker exec|run` passes only as the one Docker word,
// where nothing else can hide behind it. Case-insensitive for `Docker.exe`.
const DOCKER = /\bdocker(?:-compose)?(?:\.exe)?(?![\w.-])/gi
const PAYLOAD =
  /^docker(?:\.exe)?\s+(?:(?:compose|container)\s+)?(?:exec|run)\s|^docker-compose(?:\.exe)?\s+(?:exec|run)\s/i
// Why a backslash too (Codex r9): `ssh host "docker compose down \"--volumes\""` hands on a plain flag.
const WORD = String.raw`\s[\\"']*`
const REMOVE = new RegExp(String.raw`${WORD}(?:rm|remove|down|prune)\b`, 'i')
const VOLUME_FLAG = new RegExp(String.raw`${WORD}(?:-[a-z]*v[a-z]*|--volumes)\b`, 'i')
const VOLUME_DROP = new RegExp(String.raw`${WORD}volume[\\"']*\s+[\\"']*(?:rm|remove|prune)\b`, 'i')
const SYSTEM_PRUNE = new RegExp(String.raw`${WORD}system[\\"']*\s+[\\"']*prune\b`, 'i')

let lastCheck = { command: '', loses: false }

/** Any Docker call that drops volumes, run here or in a script it hands on (`ssh host '…'`). */
export function losesDockerVolumes(command: string): boolean {
  if (command === lastCheck.command) {
    return lastCheck.loses
  }
  const starts = [...command.matchAll(DOCKER)].map((match) => match.index)
  const text = starts.length > 0 ? command.slice(starts[0]) : ''
  const payload = starts.length === 1 && PAYLOAD.test(text)
  // Earliest positions settle it: a later subcommand or prune never adds a match, so one pass each.
  const remove = text.search(REMOVE)
  const prune = text.search(SYSTEM_PRUNE)
  const loses =
    !payload &&
    ((remove >= 0 && VOLUME_FLAG.test(text.slice(remove + 1))) ||
      VOLUME_DROP.test(text) ||
      (prune >= 0 && /--volumes\b/.test(text.slice(prune))))
  lastCheck = { command, loses }
  return loses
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
