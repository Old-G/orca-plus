// Custom build (P3 26.12): plan rows and stage records → what the Progress screen draws. Pure.
import {
  HQ_PROGRESS_STAGES,
  type HqProgress,
  type HqProgressChat,
  type HqProgressGroup,
  type HqProgressInput,
  type HqProgressPoint,
  type HqProgressPointState,
  type HqProgressProject,
  type HqProgressState,
  type HqProgressTask,
  type HqProgressWork
} from './hq-progress'
import {
  hqKnownProject,
  hqProjectAround,
  hqProjectNames,
  type HqProgressProjectRef
} from './hq-progress-project'
import { HQ_WORK_STANDS, type PulseWorkTask } from './hq-work-plan'
import type { HqWorkStage, HqWorkStageRecord, HqWorkStageState } from './hq-work-stage'

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const GROUPS: readonly HqProgressGroup[] = ['owner', 'stuck', 'going', 'unknown', 'accepted']

type PlanRow = { work: HqProgressWork; task: PulseWorkTask }

type TaskSource = {
  work: string
  row: string
  /** Null: a chat without a plan, or a recorded row its plan no longer shows. */
  planRow: PlanRow | null
  state: HqProgressState | null
  chat: HqProgressChat | null
}

const rowKey = (work: string, row: string): string => `${work}\u0000${row}`
const plain = (text: string): string =>
  text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()

function askPoint(source: TaskSource, stage: HqWorkStage | null): HqProgressPoint {
  const [asked, messageId] = source.state?.ask?.split('#') ?? []
  // Why still `unknown`: the first chat may open with another agent's brief, not with the owner's words.
  const first = source.work.startsWith('chat:') ? source.work.slice('chat:'.length) : null
  const sessionId = asked ?? first
  return {
    stage: 'ask',
    state: asked && stage ? 'passed' : 'unknown',
    chat: sessionId ? { sessionId, messageId: messageId ?? null } : null,
    page: null,
    at: null,
    evidence: null
  }
}

function recordChat(source: TaskSource, record: HqWorkStageRecord): string | null {
  const { planRow } = source
  const byLead = record.sessionId !== null && planRow?.work.leads.includes(record.sessionId)
  return record.stage === 'doing' && byLead
    ? (planRow?.task.sessionId ?? record.sessionId)
    : record.sessionId
}

function pointsOf(source: TaskSource): HqProgressPoint[] {
  const records = source.state?.stages ?? []
  const current = source.state?.current ?? null
  const at = current ? HQ_PROGRESS_STAGES.indexOf(current.stage) : -1
  const recorded = HQ_PROGRESS_STAGES.slice(1).map((stage, index): HqProgressPoint => {
    const place = index + 1
    const record = records.find((item) => item.stage === stage)
    // Why: after a step back the old check proves nothing about the new work.
    const outdated = records.some(
      (item) => record && item.id > record.id && HQ_PROGRESS_STAGES.indexOf(item.stage) < place
    )
    const planned = stage === 'plan' && !record && source.planRow !== null
    let state: HqProgressPointState = 'unknown'
    if (current) {
      if (place === at) {
        state = 'current'
      } else if (place > at) {
        state = 'ahead'
      } else {
        state = planned || (record && !outdated) ? 'passed' : 'skipped'
      }
    }
    // Why the row's chat without a record: the plan names who does it, so a grey point still opens it.
    const sessionId = record
      ? recordChat(source, record)
      : stage === 'doing'
        ? (source.planRow?.task.sessionId ?? null)
        : null
    return {
      stage,
      state,
      chat: sessionId ? { sessionId, messageId: null } : null,
      page: planned ? (source.planRow?.work.planPath ?? null) : null,
      at: record?.at ?? null,
      evidence: record?.evidence ?? null
    }
  })
  return [askPoint(source, current?.stage ?? null), ...recorded]
}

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
  const { work, row, planRow, state, chat } = source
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
    title: plain(planRow?.task.task ?? chat?.title ?? '') || row || null,
    caption: captionOf(source),
    stage: current?.stage ?? null,
    points: pointsOf(source),
    group,
    labels: [
      ...(waits ? (['read-report'] as const) : []),
      ...(unfinished ? (['not-finished'] as const) : [])
    ],
    stalled,
    closedInPlan: planRow?.task.done ?? false,
    report: state?.report ?? null,
    lastAt: current?.at ?? null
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
  for (const state of input.stages) {
    const exact = rowKey(state.work, state.task)
    const key = rows.has(exact) ? exact : (byWord.get(exact) ?? '')
    if (rows.has(key) && !states.has(key)) {
      states.set(key, state)
      continue
    }
    const chat =
      [state.current.sessionId, state.work.replace(/^chat:/, '')]
        .map((id) => (id ? chatOf.get(id) : undefined))
        .find((found) => found !== undefined) ?? null
    extra.push({ work: state.work, row: state.task, planRow: null, state, chat })
  }
  const planned = [...rows].map(([key, planRow]) => ({
    work: planRow.work.key,
    row: planRow.task.id,
    planRow,
    state: states.get(key) ?? null,
    chat: null
  }))
  return [...planned, ...extra]
}

const byUrgency = (a: HqProgressTask, b: HqProgressTask): number =>
  GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || (b.lastAt ?? 0) - (a.lastAt ?? 0)

/** A project is on the screen only while one of its open tasks moves or waits for something. */
const inWork = (task: HqProgressTask): boolean => !task.stalled || task.labels.length > 0

function looseChats(input: HqProgressInput): HqProgressChat[] {
  const taken = new Set([
    ...input.works.flatMap((work) => [
      ...work.leads,
      ...work.chats,
      ...work.tasks.flatMap((task) => task.sessionId ?? [])
    ]),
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
  const projects = new Map<string, HqProgressProject>()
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
      accepted: [],
      unrecorded: [],
      chatsWithoutTask: 0
    }
    projects.set(key, project)
    if (task.stage === 'accepted') {
      project.accepted.push(task)
    } else if (
      task.stage === null &&
      (task.closedInPlan || source.planRow?.work.state === 'done')
    ) {
      project.unrecorded.push(task)
    } else {
      project.tasks.push(task)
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
    .filter((project) => project.tasks.some(inWork))
    .map((project) => ({
      ...project,
      tasks: project.tasks.toSorted(byUrgency),
      accepted: project.accepted.toSorted(byUrgency)
    }))
  const lastAt = Math.max(0, ...input.stages.map((state) => state.current.at))
  return {
    projects: shown.toSorted((a, b) => byUrgency(a.tasks[0], b.tasks[0])),
    chatsWithoutTask: loose.length + homelessChats,
    lastAt: lastAt || null
  }
}
