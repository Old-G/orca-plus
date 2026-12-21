// Custom build (auto-approve): what a rule knows about the call it holds, carried on the action so the
// auto-approve switches never re-guess it from display text.
import type { PulseDraftKind } from '../pulse-types'
import type { OutgoingHoldClass } from './outgoing-action'
import { SCHEMA_MIGRATION, writesSql } from './outgoing-remote-write'

export type HoldSpec = OutgoingHoldClass | ((command: string) => OutgoingHoldClass)

/** A rule that names no class fails closed: people-facing kinds are messages, the rest prod. */
export function defaultHoldClass(draftKind: PulseDraftKind): OutgoingHoldClass {
  return draftKind === 'other' ? 'prod' : 'message'
}

export function worstHold(classes: OutgoingHoldClass[]): OutgoingHoldClass {
  return classes.includes('prod') ? 'prod' : classes.includes('message') ? 'message' : 'other'
}

/** A server write is prod when it runs SQL or a schema migration; a `.env`-only edit is agent work. */
export function remoteWriteHold(command: string): OutgoingHoldClass {
  return SCHEMA_MIGRATION.test(command) || writesSql(command) ? 'prod' : 'other'
}

const API_CALL = /\b(?:gh|glab)\s+api\b/
// Why anchored to the repo (Codex r3): `repos/releases/site` is a whole repo whose owner is named `releases`.
// A ref, release, issue, label, hook or CI object inside a repo; the repo or an org itself has no tail.
const API_SMALL_OBJECT =
  /^\/?(?:repos\/[^/\s]+\/[^/\s]+|projects\/[^/\s]+)\/(?:git\/refs|branches|tags|releases|issues|labels|comments|hooks|keys|variables|secrets|pipelines|merge_requests|actions\/(?:runs|caches|secrets|variables))\/[\w%.{}-]/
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
const DOCKER_VOLUME_LOSS =
  /\bdocker(?:\b[^\n;|&]*?\s|-)compose\b[^\n;|&]*\sdown\b[^\n;|&]*\s(?:-[a-z]*v[a-z]*|--volumes)\b|\bdocker\b[^\n;|&]*?\s(?:volume\s+(?:rm|prune)|system\s+prune\b[^\n;|&]*--volumes)\b/i

/** Whole-command prod text for a call that reaches a server: destruction, SQL writes, migrations, lost volumes. */
export function lossesOnServer(
  command: string,
  isOwnWork: (text: string) => boolean,
  destruction: RegExp
): boolean {
  return (
    DOCKER_VOLUME_LOSS.test(command) ||
    SCHEMA_MIGRATION.test(command) ||
    writesSql(command) ||
    (destruction.test(command) && !isOwnWork(command))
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
