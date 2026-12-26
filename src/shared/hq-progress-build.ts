// Custom build (P3 26.12): plan rows and stage records → what the Progress screen draws. Pure.
import type {
  HqProgress,
  HqProgressAccepted,
  HqProgressChat,
  HqProgressGroup,
  HqProgressInput,
  HqProgressOwnChat,
  HqProgressProject,
  HqProgressState,
  HqProgressTask
} from './hq-progress'
import {
  hqKnownProject,
  hqProjectAround,
  hqProjectNames,
  type HqProgressProjectRef
} from './hq-progress-project'
import { hqProgressPoints, type PlanRow, type TaskSource } from './hq-progress-points'
import { hqWorkPlanRowShown } from './hq-work-done'
import { HQ_WORK_STANDS } from './hq-work-plan'
import type { HqWorkStageState } from './hq-work-stage'

/** The line of his closed chats, where a plan's line has the plan's key. */
const OWN_CHATS = 'chat:'
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const GROUPS: readonly HqProgressGroup[] = ['owner', 'stuck', 'going', 'unknown', 'accepted']

const rowKey = (work: string, row: string): string => `${work}\u0000${row}`
const plain = (text: string): string =>
  text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** A report he has not answered with Done; the one he accepted is not shown to him again. */
function reportWaits({ current, stages, report }: HqWorkStageState): boolean {
  const accepted = stages.find((record) => record.stage === 'accepted')
  return (
    current.stage === 'works' &&
    report !== null &&
    (!accepted || stages.some((record) => record.id > accepted.id && record.report !== null))
  )
}

function captionOf(source: TaskSource): HqProgressTask['caption'] {
  const last = source.state?.current
  const said = last?.partial ?? last?.note ?? last?.evidence
  if (said) {
    return { text: plain(said), source: 'record' }
  }
  const status = plain(source.planRow?.task.status ?? '')
  return status ? { text: status, source: 'plan' } : null
}

function taskOf(source: TaskSource, now: number): HqProgressTask {
  const { work, row, planRow, state, chat, own } = source
  const current = state?.current ?? null
  const waits = state !== null && reportWaits(state)
  const unfinished = current !== null && current.partial !== null && current.stage !== 'accepted'
  const stalled = current
    ? current.stage !== 'accepted' && !waits && now - current.at >= WEEK_MS
    : planRow !== null && !planRow.task.done && planRow.work.stateWhy === HQ_WORK_STANDS
  let group: HqProgressGroup = current ? 'going' : 'unknown'
  if (current?.stage === 'accepted') {
    group = 'accepted'
  } else if (waits) {
    group = 'owner'
  } else if (unfinished || (current && stalled)) {
    group = 'stuck'
  }
  return {
    key: row ? `${work}:${row}` : work,
    work,
    row,
    title: plain(planRow?.task.task ?? own?.title ?? chat?.title ?? '') || row || null,
    caption: captionOf(source),
    stage: current?.stage ?? null,
    points: hqProgressPoints(source),
    group,
    labels: [
      ...(waits ? (['read-report'] as const) : []),
      ...(unfinished ? (['not-finished'] as const) : [])
    ],
    stalled,
    closedInPlan: planRow?.task.done ?? false,
    report: state?.report ?? null,
    ...(own ? { chat: own.last } : {}),
    lastAt: current?.at ?? null,
    press: {
      work: state?.work ?? work,
      // Why the first word: chats record «T1» for a plan's «T1 (DEV-1)».
      task: state?.task ?? source.recordsAs,
      seen: current?.id ?? null,
      shown: planRow ? hqWorkPlanRowShown(planRow.task) : null
    }
  }
}

function sourcesOf(input: HqProgressInput, chatOf: Map<string, HqProgressChat>): TaskSource[] {
  const rows = new Map<string, PlanRow>()
  for (const work of input.works) {
    for (const task of work.tasks) {
      rows.set(rowKey(work.key, task.id), { work, task })
    }
  }
  // Why the first word: a plan may write «T1 (DEV-1)» where the record says «T1».
  const byWord = new Map<string, string>()
  for (const [key, { work, task }] of rows) {
    const word = rowKey(work.key, task.id.split(/\s/)[0])
    byWord.set(word, byWord.has(word) ? '' : key)
  }
  const states = new Map<string, HqProgressState>()
  const extra: TaskSource[] = []
  const ownOf = new Map<string, HqProgressOwnChat>(
    (input.ownChats ?? []).flatMap((own) => own.chats.map((id) => [`chat:${id}`, own] as const))
  )
  const carded = new Set<string>()
  for (const state of input.stages) {
    const exact = rowKey(state.work, state.task)
    const key = rows.has(exact) ? exact : (byWord.get(exact) ?? '')
    if (rows.has(key) && !states.has(key)) {
      states.set(key, state)
      continue
    }
    const own = ownOf.get(state.work)
    // Why any chat of the handoffs: a link found later moves the first one, and the older record is the same card.
    if (own && (carded.has(own.first) || (own.planned && state.current.stage !== 'accepted'))) {
      continue
    }
    if (own) {
      carded.add(own.first)
    }
    const chat =
      [state.current.sessionId, state.work.replace(/^chat:/, '')]
        .map((id) => (id ? chatOf.get(id) : undefined))
        .find((found) => found !== undefined) ?? null
    extra.push({
      work: state.work,
      row: state.task,
      recordsAs: state.task,
      planRow: null,
      state,
      chat,
      ...(own ? { own } : {})
    })
  }
  for (const own of input.ownChats ?? []) {
    if (!own.planned && !carded.has(own.first)) {
      const work = `chat:${own.first}`
      extra.push({ work, row: '', recordsAs: '', planRow: null, state: null, chat: null, own })
    }
  }
  const planned = [...rows].map(([key, planRow]) => ({
    work: planRow.work.key,
    row: planRow.task.id,
    recordsAs: byWord.get(rowKey(planRow.work.key, planRow.task.id.split(/\s/)[0]))
      ? planRow.task.id.split(/\s/)[0]
      : planRow.task.id,
    planRow,
    state: states.get(key) ?? null,
    chat: null
  }))
  return [...planned, ...extra]
}

const byUrgency = (a: HqProgressTask, b: HqProgressTask): number =>
  GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || (b.lastAt ?? 0) - (a.lastAt ?? 0)

/**
 * A project is on the screen while one of its open tasks moves, waits for something, or was already there:
 * a week of silence takes nothing off, only Done does.
 */
const holds = (source: TaskSource): boolean =>
  source.state !== null || source.own !== undefined || source.planRow?.task.kept === true

function byPress(accepted: HqProgressAccepted[]): HqProgressAccepted[] {
  const presses = new Map<string, HqProgressAccepted>()
  for (const one of accepted) {
    const press = presses.get(one.key)
    if (press) {
      press.tasks.push(...one.tasks)
    } else {
      presses.set(one.key, one)
    }
  }
  return [...presses.values()].toSorted((a, b) => b.at - a.at)
}

function looseChats(input: HqProgressInput): HqProgressChat[] {
  const taken = new Set([
    ...input.works.flatMap((work) => [
      ...work.leads,
      ...work.chats,
      ...work.tasks.flatMap((task) => task.sessionId ?? [])
    ]),
    ...(input.ownChats ?? []).flatMap((own) => own.chats),
    ...input.stages.flatMap((state) => [
      state.work.replace(/^chat:/, ''),
      ...state.stages.flatMap((record) => record.sessionId ?? [])
    ])
  ])
  return input.chats.filter(
    (chat) => ![chat.sessionId, ...chat.continues].some((id) => taken.has(id))
  )
}

export function buildHqProgress(input: HqProgressInput): HqProgress {
  const chatOf = new Map(
    input.chats.flatMap((chat) =>
      [...chat.continues, chat.sessionId].map((id) => [id, chat] as const)
    )
  )
  const names = hqProjectNames(input.projects)
  const ofRepo = (repoId: string | null | undefined): HqProgressProjectRef | null => {
    const found = input.projects.find((project) => project.id === repoId)
    return found ? { repoId: found.id, name: found.displayName } : null
  }
  const plans = new Map(input.works.map((work) => [work.key, work.planPath]))
  const titles = new Map(input.works.map((work) => [work.key, work.title]))
  const projects = new Map<string, HqProgressProject>()
  const held = new Set<string>()
  const accepted: HqProgressAccepted[] = []
  let homelessChats = 0
  for (const source of sourcesOf(input, chatOf)) {
    const task = taskOf(source, input.now)
    const planned = source.planRow?.task
    const plan = plans.get(source.work)
    const known =
      hqKnownProject(planned?.project, names) ??
      hqKnownProject(planned ? planned.chatProject : source.chat?.project, names) ??
      hqKnownProject(source.state?.chatProject, names) ??
      ofRepo(source.state?.chatRepoId) ??
      hqKnownProject(source.own?.project, names) ??
      ofRepo(source.own?.repoId) ??
      (plan ? hqProjectAround(plan, input.projects) : null)
    if (!known) {
      homelessChats += source.work.startsWith('chat:') ? 1 : 0
      continue
    }
    const key = known.repoId
    const project = projects.get(key) ?? {
      key,
      ...known,
      tasks: [],
      closed: [],
      accepted: [],
      unrecorded: [],
      chatsWithoutTask: 0
    }
    projects.set(key, project)
    if (task.stage === 'accepted') {
      project.accepted.push(task)
      const at = task.lastAt ?? 0
      accepted.push({
        key: `${key}:${source.work}:${at}`,
        ...known,
        title: titles.get(source.work) ?? null,
        at,
        tasks: [task]
      })
    } else if (
      holds(source) &&
      (task.closedInPlan || source.own?.closed) &&
      task.labels.length === 0
    ) {
      held.add(key)
      const line = source.own ? OWN_CHATS : source.work
      const closed = project.closed.find(({ plan: of }) => of === line)
      if (closed) {
        closed.tasks.push(task)
      } else {
        const title = source.own ? null : (titles.get(source.work) ?? source.work)
        project.closed.push({ plan: line, title, tasks: [task] })
      }
    } else if (
      !holds(source) &&
      task.stage === null &&
      (task.closedInPlan || source.planRow?.work.state === 'done')
    ) {
      project.unrecorded.push(task)
    } else {
      project.tasks.push(task)
      if (holds(source) || !task.stalled || task.labels.length > 0) {
        held.add(key)
      }
    }
  }
  const loose = looseChats(input)
  for (const chat of loose) {
    const project = projects.get(hqKnownProject(chat.project, names)?.repoId ?? '')
    if (project) {
      project.chatsWithoutTask += 1
    }
  }
  const shown = [...projects.values()]
    .filter((project) => held.has(project.key))
    .map((project) => ({
      ...project,
      tasks: project.tasks.toSorted(byUrgency),
      accepted: project.accepted.toSorted(byUrgency)
    }))
  const lastAt = Math.max(0, ...input.stages.map((state) => state.current.at))
  return {
    projects: shown.toSorted((a, b) => {
      const [first, second] = [a.tasks[0], b.tasks[0]]
      return first && second ? byUrgency(first, second) : Number(!first) - Number(!second)
    }),
    accepted: byPress(accepted),
    chatsWithoutTask: loose.length + homelessChats,
    lastAt: lastAt || null
  }
}
