// Custom build (P1 26.12): a plan row with the project it is in and the chat that does it.
import { hqPlanRowDone } from '../../../shared/hq-plan-rows'
import { hqPlanTasks, type HqPlanTask } from '../../../shared/hq-plan-tasks'
import { hqChatRefs, type PulseWorkCard, type PulseWorkTask } from '../../../shared/hq-work-plan'
import { liveSessionOf } from './pulse-chat-chain'
import type { PulseCore } from './pulse-core'
import { samePlanSince } from './pulse-plan-names'
import { optionalText, text } from './pulse-row-fields'
import { taskLocks } from './pulse-task-locks'

const TASK_CLIP = 300

export type WorkTaskSources = {
  /** `<plan>\0<row>` → the chat that took the row last. */
  locks: Map<string, string>
  projectOf: Map<string, string | null>
  idsByPrefix: Map<string, string[]>
  idsByAddress: Map<string, string[]>
  /** Folded project name → the name Orca knows it by. */
  projects: Map<string, string>
}

const lockKey = (plan: string, row: string): string => `${plan}\u0000${row}`
const fold = (name: string): string => name.toLowerCase().replaceAll('_', '-')

function push(map: Map<string, string[]>, key: string, value: string): void {
  const list = map.get(key)
  if (list) {
    list.push(value)
  } else {
    map.set(key, [value])
  }
}

/** Read once per sync: a lookup per row would scan `sessions` a thousand times. */
export function workTaskSources(core: PulseCore): WorkTaskSources {
  const samePlan = samePlanSince(core)
  const sources: WorkTaskSources = {
    locks: new Map(
      taskLocks(core)
        .filter((lock) => samePlan(lock.plan, lock.at))
        .map((lock) => [lockKey(lock.plan, lock.row), lock.sessionId])
    ),
    projectOf: new Map(),
    idsByPrefix: new Map(),
    idsByAddress: new Map(),
    projects: new Map()
  }
  const uses = new Map<string, number>()
  for (const row of core.db.prepare('SELECT session_id, address, project FROM sessions').all()) {
    const id = text(row, 'session_id')
    const address = optionalText(row, 'address')
    const project = optionalText(row, 'project')
    sources.projectOf.set(id, project)
    push(sources.idsByPrefix, id.slice(0, 8), id)
    if (address) {
      push(sources.idsByAddress, address, id)
    }
    if (project) {
      uses.set(project, (uses.get(project) ?? 0) + 1)
    }
  }
  for (const [project] of [...uses].sort((a, b) => a[1] - b[1])) {
    sources.projects.set(fold(project), project)
  }
  return sources
}

/** One chat for these ids, or none: an id prefix or an address can be shared, and a guess opens a wrong chat. */
function oneChat(core: PulseCore, ids: readonly string[], done: boolean): string | null {
  // Why: a finished row keeps the chat that did it; its successor may be on another row by now.
  if (ids.length === 1 && done) {
    return ids[0]
  }
  const live = new Set(ids.map((id) => liveSessionOf(core, id)))
  return live.size === 1 ? [...live][0] : null
}

function chatOf(
  core: PulseCore,
  plan: string,
  row: HqPlanTask,
  sources: WorkTaskSources
): string | null {
  const { locks, projectOf, idsByPrefix, idsByAddress } = sources
  const done = hqPlanRowDone(row.status)
  // Why the first word: a plan may write «T1 (DEV-1)» where the launch locked «T1».
  const held = locks.get(lockKey(plan, row.id)) ?? locks.get(lockKey(plan, row.id.split(/\s/)[0]))
  if (held) {
    return oneChat(core, [held], done)
  }
  const refs = hqChatRefs(row.chat)
  const candidates = [
    ...refs.sessionRefs.map((ref) =>
      ref.length > 8 || projectOf.has(ref) ? [ref] : (idsByPrefix.get(ref) ?? [])
    ),
    ...refs.addresses.map((address) => idsByAddress.get(address) ?? [])
  ]
  for (const ids of candidates) {
    const chat = oneChat(core, ids, done)
    if (chat) {
      return chat
    }
  }
  return null
}

function projectOf(cell: string, chat: string | null, sources: WorkTaskSources): string | null {
  const named = cell
    .replaceAll('`', '')
    .split(/[(,]|\s[+/]\s/)[0]
    .trim()
  const written = /\p{L}/u.test(named) ? named : null
  const known = written ? sources.projects.get(fold(written)) : undefined
  return known ?? (chat ? sources.projectOf.get(chat) : null) ?? written
}

export function workTasks(
  core: PulseCore,
  file: { key: string; text: string; closedTexts?: string[] },
  sources: WorkTaskSources
): PulseWorkTask[] {
  return hqPlanTasks(file.text, file.closedTexts).map((row) => {
    const sessionId = chatOf(core, file.key, row, sources)
    return {
      id: row.id,
      task: row.task.slice(0, TASK_CLIP),
      project: projectOf(row.project, sessionId, sources),
      sessionId,
      status: row.status,
      done: hqPlanRowDone(row.status)
    }
  })
}

export function parseCard(row: Record<string, unknown>): PulseWorkCard {
  // Why a plain parse: the card is only ever written by syncWorks from a typed PulseWorkCard.
  const card: PulseWorkCard = JSON.parse(String(row.card))
  // Why: the card of a plan gone before the build that added `tasks` is never rewritten.
  return { ...card, tasks: card.tasks ?? [] }
}

/** The card as the screens before Progress see it, to compare. */
export function withoutTasks(card: PulseWorkCard): string {
  return JSON.stringify({ ...card, tasks: undefined })
}
