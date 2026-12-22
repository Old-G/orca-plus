// Custom build (auto-approve): what a rule knows about the call it holds, carried on the action so the
// auto-approve switches never re-guess it from display text.
import type { PulseDraftKind } from '../pulse-types'
import type { OutgoingHoldClass } from './outgoing-action'
import { isSharedBranch } from './outgoing-git-push-rules'

/** A rule that names no class fails closed: people-facing kinds are messages, the rest prod. */
export function defaultHoldClass(draftKind: PulseDraftKind): OutgoingHoldClass {
  return draftKind === 'other' ? 'prod' : 'message'
}

export function worstHold(classes: OutgoingHoldClass[]): OutgoingHoldClass {
  return classes.includes('prod') ? 'prod' : classes.includes('message') ? 'message' : 'other'
}

// A whole repo, project, group or org (`repos/$REPO` holds both parts of the name); what is inside a
// repo is small and journaled.
const API_PATH = /^(?:\/?(?:repos|projects|orgs|users?|groups|enterprises|teams)\/|\$\{?\w+\}?\/)/
const API_WHOLE =
  /^\/?(?:repos\/[^/\s]+\/[^/\s]+|(?:repos|projects|orgs|users?|groups|enterprises|teams)\/[^/\s]+)\/?$/
const API_BRANCH = /\/(?:git\/refs\/heads|branches)\/([^\s?]+)/

/** A `gh api` / `glab api` delete of a whole repo or a shared branch, or of a path the text hides. */
export function deletesWholeRepo(segment: string): boolean {
  const paths = segment
    .split(/\s+/)
    .map((word) => word.replace(/^['"]+|['")]+$/g, ''))
    .filter((word) => API_PATH.test(word))
  return (
    paths.length === 0 ||
    paths.some(
      (path) =>
        API_WHOLE.test(path) ||
        path.includes('..') ||
        isSharedBranch(decodeURIComponentSafe(API_BRANCH.exec(path)?.[1] ?? ''))
    )
  )
}

function decodeURIComponentSafe(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

const DOCKER = /\bdocker\b/i
const DOCKER_DROP = /(?<![-\w./])(?:rm|remove|down|prune)\b/i
const DOCKER_VOLUME_FLAG = /(?<![-\w])(?:-(?=[a-z]*v)[a-z]+|--volumes)\b/i
// Why: `docker rm -f probe; docker logs app | grep -v INFO` — that `-v` is grep's (5 of 26 cards a day).
const GREP_FLAGS = /\b[ef]?grep(?:\s+-[\w-]+)+/gi
// Why (review r2, 22.12): `docker rm -f probe; docker run -v …` — that `-v` is the next call's.
const NEXT_DOCKER = /[\n;&|]\s*(?:sudo\s+)?docker\b/i
// A named volume emptied from inside a container that mounts it.
const VOLUME_EMPTIED =
  /\bdocker\s[^\n;|&]{0,200}?\brun\s[^\n;|&]{0,200}?\s(?:-v|--volume)[=\s]\s*["']?[\w][\w.-]*:[^\n;|&]{0,200}?\brm\s+-\w*r/i
const DOCKER_VOLUME_DROP = /\bvolume["']?\s+["']?(?:rm|remove|prune)\b/i

function textAfter(text: string, word: RegExp): string | null {
  const found = word.exec(text)
  return found && text.slice(found.index + found[0].length)
}

/**
 * Docker that drops volumes, by any daemon or alias: `docker`, then a delete word, then a volume flag, in
 * this order anywhere in the command; or `volume rm`.
 * Why no parsing (Codex, 22.12, eight rounds): each option, quote and separator a pattern spelled out left
 * another spelling that lost volumes without a card. The odd extra card (`docker exec c rm -v f`) is cheaper.
 */
export function dropsDockerVolumes(command: string): boolean {
  const call = textAfter(command, DOCKER)
  if (call === null) {
    return false
  }
  return (
    DOCKER_VOLUME_DROP.test(call) ||
    VOLUME_EMPTIED.test(command) ||
    call.split(NEXT_DOCKER).some((one) => {
      const dropped = textAfter(one, DOCKER_DROP)?.replace(GREP_FLAGS, ' ')
      return !!dropped && DOCKER_VOLUME_FLAG.test(dropped)
    })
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

const MOVES_MONEY = /^(?:refunds?|charge|payouts?|disburse|rebill)$/
const PAYMENT = /^(?:pay|payments?|invoices?|subscriptions?|transactions?|funds|money)$/
const PAYMENT_ACT =
  /^(?:create|make|send|submit|process|execute|void|cancel|retry|transfer|capture|withdraw)$/

/** A tool whose name says it moves money. */
export function movesMoney(verbs: string[]): boolean {
  return (
    verbs.some((token) => MOVES_MONEY.test(token)) ||
    (verbs.some((token) => PAYMENT.test(token)) && verbs.some((token) => PAYMENT_ACT.test(token)))
  )
}
