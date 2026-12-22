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

// Lead 22.12, a rule by meaning: any engine, any delete verb, any volume sign.
const ENGINE = /\b(?:docker|podman|nerdctl)\b/i
const DOCKER_DROP = /(?<![-\w./])(?:rm|remove|down|prune|delete)\b/i
const DOCKER_VOLUME_FLAG = /(?<![-\w])(?:-[a-z]*v|--volumes?\b)/i
// Why: `docker rm -f probe; docker logs app | grep -v INFO` — that `-v` is grep's (5 of 26 cards a day).
const GREP_FLAGS = /\b[ef]?grep(?:\s+-[\w-]+)+/gi
// Why (review r2, 22.12): `docker rm -f probe; docker run -v …` — that `-v` is the next call's.
const NEXT_ENGINE = /[\n;&|]\s*(?:sudo\s+)?(?:docker|podman|nerdctl)\b/i
// Why the lookbehind (Codex on #319): in `inspect --type "volume" prune` the word is an option value.
const NOT_VALUE = String.raw`(?<!--(?:type|filter)[\s=]+["']?)`
// Any `volume` subcommand changes volumes unless its first word past options is a read (Codex on #319:
// `podman volume --log-level=debug rm data`, `docker volume 2>/dev/null rm data`).
// Why nothing but options before it: a commit message says "Docker command that drops volumes keeps …".
const ENGINE_OPTIONS = String.raw`(?:-(?:[^\n;|&"'\\]|\\.|"[^"\n]*"|'[^'\n]*')*?\s["']?)?`
const DOCKER_VOLUME_CHANGE = new RegExp(
  String.raw`\b(?:docker|podman|nerdctl)["']?\s+["']?${ENGINE_OPTIONS}(?<![-\w=./])${NOT_VALUE}volumes?["']?(?!(?:\s+["']?-\S*)*\s+["']?(?:ls|list|inspect|--help)["']?(?:[\s;|&()<>]|$))\s+\S`,
  'i'
)
// Why beside the rule above (review of #335): `D=docker; $D volume rm data` names the engine far from `volume`.
const VOLUME_DROP = new RegExp(
  String.raw`${NOT_VALUE}\bvolume["']?\s+["']?(?:rm|remove|prune)\b`,
  'i'
)

// One `run`/`create` call: a line continuation, a quoted script (`sh -c 'cd /d && rm f'`), a heredoc stay inside.
// Why a quote opens only after a space or `=`: the closing quote of `ssh host '…'` must not join the next command.
const CONTAINER_RUN =
  /(?<![-\w])(?:run|create)\b(?:(?<=[\s=])(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*')|\\[\s\S]|<<[\s\S]*|[^\n;|&\\])*/gi
const MOUNT = /(?<![-\w])(?:-[a-z]*v|--volumes?(?:-from)?\b|--mount\b)/i
const RUNS_RM = /(?<![-\w./])(?:\/(?:usr\/)?bin\/)?rm(?![-\w./])/i

// Why (Codex on #319): `docker run -v data:/d img rm -rf /d` names its volume before the delete.
function mountsThenRemoves(call: string): boolean {
  return (call.match(CONTAINER_RUN) ?? []).some((run) => MOUNT.test(run) && RUNS_RM.test(run))
}

function textAfter(text: string, word: RegExp): string | null {
  const found = word.exec(text)
  return found && text.slice(found.index + found[0].length)
}

/**
 * A container engine call that drops or changes volumes: `docker`/`podman`/`nerdctl`, then a delete word,
 * then a volume flag, in this order before the next engine call; a mounted `run` that runs `rm`; or any
 * `volume` subcommand but a read.
 * Why no parsing (Codex, 22.12, eight rounds): each option, quote and separator a pattern spelled out left
 * another spelling that lost volumes without a card.
 * Why `docker exec c rm -v f` keeps its card too (Codex on #319): a container's `rm` may empty a mounted volume.
 */
export function dropsDockerVolumes(command: string): boolean {
  const call = textAfter(command, ENGINE)
  if (call === null) {
    return false
  }
  return (
    DOCKER_VOLUME_CHANGE.test(command) ||
    VOLUME_DROP.test(call) ||
    mountsThenRemoves(call) ||
    call.split(NEXT_ENGINE).some((one) => {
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
