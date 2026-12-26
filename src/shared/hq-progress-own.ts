// Custom build (P9): the records of a chat the owner opened himself, one history for all its handoffs. Pure.
import type { HqProgressOwnChat, HqProgressState } from './hq-progress'
import type { HqWorkStageRecord, HqWorkStageState } from './hq-work-stage'

type Named = { id: number; said: string }

/** Every report (or request) the host still names, with its record. */
function namedIn({ stages, ...state }: HqWorkStageState, field: 'report' | 'ask'): Named[] {
  const [said, id] = [state[field], state[`${field}Id`]]
  return [
    ...stages.flatMap((record) => {
      const text = record[field]
      return text ? [{ id: record.id, said: text }] : []
    }),
    ...(said && id ? [{ id, said }] : [])
  ]
}

/** A report he has not answered with Done; the one he accepted is not shown to him again. */
export function hqReportWaits(state: HqWorkStageState): boolean {
  const accepted = state.stages.find((record) => record.stage === 'accepted')
  return (
    state.current.stage === 'works' &&
    state.report !== null &&
    (!accepted || namedIn(state, 'report').some(({ id }) => id > accepted.id))
  )
}

/**
 * Why merged: a chat may record before its handoff is known, under its own key. As under one key, his Done
 * holds until the work is started again. `states`: the one written last first.
 */
function mergedState(states: readonly HqProgressState[]): HqProgressState {
  const [latest] = states
  if (states.length === 1) {
    return latest
  }
  const all = states.flatMap(({ stages }) => stages).toSorted((a, b) => a.id - b.id)
  const done = all.findLast(({ stage }) => stage === 'accepted')
  const again = all.some(
    ({ id, stage }) => done && id > done.id && (stage === 'plan' || stage === 'doing')
  )
  const records = done && !again ? all.filter(({ id }) => id <= done.id) : all
  const last = new Map<string, HqWorkStageRecord>()
  for (const record of records) {
    last.delete(record.stage)
    last.set(record.stage, record)
  }
  const current = records.at(-1) ?? latest.current
  // Why up to the last record kept: an accepted card opens what he accepted, not what came after.
  const lastNamed = (field: 'report' | 'ask'): Named | undefined =>
    states
      .flatMap((state) => namedIn(state, field))
      .filter(({ id }) => !done || again || id <= done.id)
      .toSorted((a, b) => a.id - b.id)
      .at(-1)
  const [report, ask] = [lastNamed('report'), lastNamed('ask')]
  return {
    ...latest,
    work: current.work,
    current,
    stages: [...last.values()],
    report: report?.said ?? null,
    reportId: report?.id ?? null,
    ask: ask?.said ?? null,
    askId: ask?.id ?? null
  }
}

/** Of his chats, those with a card; and the records of all other work. */
export function hqOwnCards(
  stages: readonly HqProgressState[],
  ownChats: readonly HqProgressOwnChat[]
): {
  others: HqProgressState[]
  cards: { own: HqProgressOwnChat; state: HqProgressState | null }[]
} {
  const ownOf = new Map<string, HqProgressOwnChat>(
    ownChats.flatMap((own) => own.chats.map((id) => [`chat:${id}`, own] as const))
  )
  const recorded = new Map<HqProgressOwnChat, HqProgressState[]>()
  const others: HqProgressState[] = []
  for (const state of stages) {
    const own = ownOf.get(state.work)
    if (own) {
      recorded.set(own, [...(recorded.get(own) ?? []), state])
    } else {
      others.push(state)
    }
  }
  const cards = ownChats.flatMap((own) => {
    const states = recorded.get(own)
    const state = states ? mergedState(states) : null
    // Why: the plan's rows are its cards now, but none of them has the report recorded here or his Done.
    const kept = state && (state.current.stage === 'accepted' || hqReportWaits(state))
    return own.planned && !kept ? [] : [{ own, state }]
  })
  return { others, cards }
}
