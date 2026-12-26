// Custom build (P9): the records of a chat the owner opened himself, one history for all its handoffs. Pure.
import type { HqProgressOwnChat, HqProgressState } from './hq-progress'
import type { HqWorkStageRecord, HqWorkStageState } from './hq-work-stage'

/** A report he has not answered with Done; the one he accepted is not shown to him again. */
export function hqReportWaits({ current, stages, report }: HqWorkStageState): boolean {
  const accepted = stages.find((record) => record.stage === 'accepted')
  return (
    current.stage === 'works' &&
    report !== null &&
    (!accepted || stages.some((record) => record.id > accepted.id && record.report !== null))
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
  return {
    ...latest,
    work: current.work,
    current,
    stages: [...last.values()],
    report: states.find(({ report }) => report)?.report ?? null,
    ask: states.find(({ ask }) => ask)?.ask ?? null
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
