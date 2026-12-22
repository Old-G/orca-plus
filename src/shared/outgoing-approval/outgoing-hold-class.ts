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
// Why fail closed (Codex r3-r6 on #313): parsing every option form misses some, so only a bare
// `docker exec|run` payload (`docker exec c rm -v f`) passes; `docker --debug exec …` keeps its card.
const DOCKER = String.raw`\b(?:docker(?:\.exe)?(?![\w.-])(?!\s+(?:(?:compose|container)\s+)?(?:exec|run)\s)|docker-compose(?:\.exe)?\b(?!\s+(?:exec|run)\s))`
// Why `quote` (Codex r1): a quoted `"down"` or `"--volumes"` reaches Docker as the bare word.
const dockerVolumeLoss = (quote: string): RegExp => {
  const word = String.raw`\s${quote}`
  const remove = String.raw`${DOCKER}[^\n;|&]*?${word}(?:rm|remove|down|prune)\b[^\n;|&]*${word}(?:-[a-z]*v[a-z]*|--volumes)\b`
  const drop = String.raw`${DOCKER}[^\n;|&]*?${word}(?:volume${quote}\s+${quote}(?:rm|remove|prune)\b|system${quote}\s+${quote}prune\b[^\n;|&]*${word}--volumes\b)`
  // Why case-insensitive (Codex r6): `Docker.exe` is the same program on Windows.
  return new RegExp(`${remove}|${drop}`, 'i')
}
// Why the raw text too (Codex r7): comments, `$(…)` and split ssh arguments fool a quote parser; the raw
// reading holds all the old matcher held, the word reading adds quoted paths with spaces or `&`.
const RAW_VOLUME_LOSS = dockerVolumeLoss(`["']?`)
const DOCKER_VOLUME_LOSS = dockerVolumeLoss('')
const WORD_CHAR = /[\w./:=@+-]/

/** Each quoted or escaped run becomes one word (`-f "R & D/x.yml"`); quoted runs are also returned as scripts. */
function shellWords(command: string): { words: string; scripts: string[] } {
  let words = ''
  const scripts: string[] = []
  for (let i = 0; i < command.length; i++) {
    const char = command[i]
    if (char === '\\' && i + 1 < command.length) {
      const next = command[++i]
      words += WORD_CHAR.test(next) ? next : '_'
    } else if (char === '"' || char === "'") {
      let script = ''
      for (i++; i < command.length && command[i] !== char; i++) {
        if (char === '"' && command[i] === '\\' && i + 1 < command.length) {
          i++
        }
        script += command[i]
      }
      scripts.push(script)
      words += script ? script.replace(/[^\w./:=@+-]/g, '_') : '_'
    } else {
      words += char
    }
  }
  return { words, scripts }
}

let lastCheck = { command: '', loses: false }

/** Any Docker call that drops volumes, in the command or in a quoted script it runs (`ssh host '…'`). */
export function losesDockerVolumes(command: string, depth = 0): boolean {
  if (depth === 0 && command === lastCheck.command) {
    return lastCheck.loses
  }
  let loses = false
  if (/docker/i.test(command)) {
    const { words, scripts } = shellWords(command)
    loses =
      RAW_VOLUME_LOSS.test(command) ||
      DOCKER_VOLUME_LOSS.test(words) ||
      (depth < 4 && scripts.some((script) => losesDockerVolumes(script, depth + 1)))
  }
  if (depth === 0) {
    lastCheck = { command, loses }
  }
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
