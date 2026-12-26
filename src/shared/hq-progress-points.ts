// Custom build (P3): the six points of one task's line, by its records and its plan row. Pure.
import {
  HQ_PROGRESS_STAGES,
  type HqProgressChat,
  type HqProgressOwnChat,
  type HqProgressPoint,
  type HqProgressPointState,
  type HqProgressState,
  type HqProgressWork
} from './hq-progress'
import type { PulseWorkTask } from './hq-work-plan'
import type { HqWorkStage, HqWorkStageRecord } from './hq-work-stage'

export type PlanRow = { work: HqProgressWork; task: PulseWorkTask }

export type TaskSource = {
  work: string
  row: string
  /** The row id a record of this task would carry. */
  recordsAs: string
  /** Null: a chat without a plan, or a recorded row its plan no longer shows. */
  planRow: PlanRow | null
  state: HqProgressState | null
  chat: HqProgressChat | null
  /** The owner's own chat this card is of. */
  own?: HqProgressOwnChat
}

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

export function hqProgressPoints(source: TaskSource): HqProgressPoint[] {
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
      page:
        planned && !source.planRow?.work.pathTaken ? (source.planRow?.work.planPath ?? null) : null,
      at: record?.at ?? null,
      evidence: record?.evidence ?? null
    }
  })
  return [askPoint(source, current?.stage ?? null), ...recorded]
}
