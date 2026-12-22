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

// Lead 22.12, a rule by meaning: any engine, any delete verb, any volume sign.
const ENGINE = /\b(?:docker|podman|nerdctl)\b/gi
const DOCKER_DROP = /(?<![-\w./])(?:rm|remove|down|prune|delete)\b/i
const DOCKER_VOLUME_FLAG = /(?<![-\w])(?:-(?=[a-z]*v)[a-z]+|--volumes)\b/i
const DOCKER_VOLUME_DROP = /(?<![-\w=./])volumes?["']?\s+["']?(?:rm|remove|prune|delete)\b/i
// Any `volume` subcommand but a read changes volumes.
const DOCKER_VOLUME_CHANGE =
  /\b(?:docker|podman|nerdctl)\b[^\n;|&]*?\s["']?volumes?["']?\s+["']?(?!(?:ls|list|inspect)\b)[a-z]/i
const ONE_PAYLOAD =
  /^(?:docker|podman|nerdctl)(?:\s+(?:compose|container))?\s+(?:exec|run)\s|^(?:docker|podman)-compose\s+(?:exec|run)\s/i

// Why (Codex on #319): `docker exec db rm -rv /var/lib/data` empties a mounted volume, so it keeps its card.
const RECURSIVE = /(?<![-\w])(?:-[a-z]*r[a-z]*|--recursive)\b/i

function textAfter(text: string, word: RegExp): string | null {
  const found = word.exec(text)
  return found && text.slice(found.index + found[0].length)
}

/**
 * A container engine call that drops or changes volumes: `docker`/`podman`/`nerdctl`, then a delete word,
 * then a volume flag, in this order anywhere in the command; or `volume rm`, or any `volume` but a read.
 * Why no parsing (Codex, 22.12, eight rounds): each option, quote and separator a pattern spelled out left
 * another spelling that lost volumes without a card.
 * Why `exec`/`run` passes only as the one engine word, without a recursive flag (#313, Codex r11): then
 * nothing can hide behind it.
 */
export function dropsDockerVolumes(command: string): boolean {
  const engines = [...command.matchAll(ENGINE)]
  if (engines.length === 0) {
    return false
  }
  const call = command.slice(engines[0].index)
  if (engines.length === 1 && ONE_PAYLOAD.test(call) && !RECURSIVE.test(call)) {
    return false
  }
  const dropped = textAfter(call, DOCKER_DROP)
  return (
    DOCKER_VOLUME_DROP.test(call) ||
    DOCKER_VOLUME_CHANGE.test(call) ||
    (dropped !== null && DOCKER_VOLUME_FLAG.test(dropped))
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
